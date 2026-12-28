"""Таблицы базы данных Taraq.

Даты хранятся текстом 'YYYY-MM-DD', время — 'HH:MM' (по Шымкенту), моменты создания — 'YYYY-MM-DD HH:MM:SS' (UTC).
Так проще сравнивать и считать свободное время. Флаги (да/нет) — числа 0/1.
"""
from django.db import models
from django.db.models import Func, Q, Value

YES_NO = [(0, 'Нет'), (1, 'Да')]


def sql_now():
    """Текущее время UTC, его ставит сама база: datetime('now')."""
    return Func(Value('now'), function='datetime', output_field=models.CharField())


class Account(models.Model):
    ROLES = [('client', 'Клиент'), ('master', 'Мастер'), ('salon', 'Салон'), ('admin', 'Суперадмин')]
    STATUSES = [('active', 'Активен'), ('pending', 'Ждёт проверки'), ('rejected', 'Отклонён'), ('blocked', 'Заблокирован')]

    phone = models.CharField('Телефон', max_length=15, unique=True)
    pass_hash = models.CharField('Пароль (зашифрован)', max_length=200, blank=True)
    role = models.CharField('Роль', max_length=10, choices=ROLES)
    name = models.CharField('Имя', max_length=80)
    status = models.CharField('Статус', max_length=10, choices=STATUSES, default='active', db_default='active')
    reject_reason = models.CharField('Причина отказа', max_length=300, null=True, blank=True)
    created_at = models.CharField('Создан (UTC)', max_length=19, db_default=sql_now(), editable=False)
    # 1 = пароль выдан администратором (временный), при входе нужно придумать новый.
    must_change_password = models.IntegerField('Сменить пароль при входе', choices=YES_NO, default=0, db_default=0)
    # Вход через Google: постоянный номер Google-аккаунта и его почта.
    google_sub = models.CharField('Google ID', max_length=100, null=True, blank=True)
    email = models.CharField('Почта', max_length=200, blank=True, default='', db_default='')
    # Заметка суперадмина о человеке (видит только админ).
    admin_note = models.TextField('Заметка админа', blank=True, default='', db_default='')

    class Meta:
        db_table = 'users'
        verbose_name = 'пользователь'
        verbose_name_plural = 'пользователи'
        constraints = [
            models.CheckConstraint(condition=Q(role__in=['client', 'master', 'salon', 'admin']), name='users_role_check'),
            models.CheckConstraint(condition=Q(status__in=['active', 'pending', 'rejected', 'blocked']), name='users_status_check'),
            models.UniqueConstraint(fields=['google_sub'], condition=Q(google_sub__isnull=False), name='idx_users_google'),
        ]

    def __str__(self):
        return f'{self.name} (+{self.phone}, {self.get_role_display()})'


class LoginSession(models.Model):
    """Вход на устройстве: телефон хранит token и присылает его с каждым запросом."""

    token = models.CharField(max_length=64, primary_key=True)
    user = models.ForeignKey(Account, on_delete=models.CASCADE, db_column='user_id', verbose_name='Пользователь')
    created_at = models.CharField('Вход (UTC)', max_length=19, db_default=sql_now(), editable=False)
    # Когда входом пользовались последний раз: давно забытые входы удаляются.
    last_used = models.CharField('Последнее использование', max_length=19, null=True, blank=True)

    class Meta:
        db_table = 'sessions'
        verbose_name = 'вход на устройстве'
        verbose_name_plural = 'входы на устройствах'


class Salon(models.Model):
    """Салон (аккаунт с ролью salon). Внутри салона может быть несколько мастеров."""

    owner = models.OneToOneField(Account, on_delete=models.CASCADE, db_column='owner_id', verbose_name='Владелец')
    name = models.CharField('Название', max_length=80, blank=True, default='', db_default='')
    phone = models.CharField('Телефон', max_length=15, blank=True, default='', db_default='')
    whatsapp = models.CharField('WhatsApp', max_length=15, blank=True, default='', db_default='')
    city = models.CharField('Город', max_length=60, blank=True, default='', db_default='')
    address = models.CharField('Адрес', max_length=200, blank=True, default='', db_default='')
    map_url = models.CharField('Ссылка на карту', max_length=500, blank=True, default='', db_default='')
    description = models.TextField('Описание', blank=True, default='', db_default='')
    photo = models.CharField('Фото', max_length=200, blank=True, default='', db_default='')

    class Meta:
        db_table = 'salons'
        verbose_name = 'салон'
        verbose_name_plural = 'салоны'

    def __str__(self):
        return self.name or f'Салон №{self.pk}'


class Master(models.Model):
    """Мастер: либо частный (user), либо сотрудник салона (salon)."""

    GENDERS = [('men', 'Мужской'), ('women', 'Женский'), ('all', 'Для всех')]

    user = models.OneToOneField(Account, on_delete=models.CASCADE, null=True, blank=True, db_column='user_id', verbose_name='Аккаунт мастера')
    salon = models.ForeignKey(Salon, on_delete=models.CASCADE, null=True, blank=True, db_column='salon_id', verbose_name='Салон')
    name = models.CharField('Имя', max_length=80, blank=True, default='', db_default='')
    phone = models.CharField('Телефон', max_length=15, blank=True, default='', db_default='')
    whatsapp = models.CharField('WhatsApp', max_length=15, blank=True, default='', db_default='')
    city = models.CharField('Город', max_length=60, blank=True, default='', db_default='')
    address = models.CharField('Адрес', max_length=200, blank=True, default='', db_default='')
    map_url = models.CharField('Ссылка на карту', max_length=500, blank=True, default='', db_default='')
    description = models.TextField('Описание', blank=True, default='', db_default='')
    gender = models.CharField('Для кого', max_length=5, choices=GENDERS, default='all', db_default='all')
    photo = models.CharField('Фото', max_length=200, blank=True, default='', db_default='')
    active = models.IntegerField('Показывать клиентам', choices=YES_NO, default=1, db_default=1)
    removed = models.IntegerField('Удалён из салона', choices=YES_NO, default=0, db_default=0)
    created_at = models.CharField('Создан (UTC)', max_length=19, db_default=sql_now(), editable=False)
    # «Рекомендуем»: мастер показывается первым на главной и в списке.
    featured = models.IntegerField('Рекомендуем', choices=YES_NO, default=0, db_default=0)

    class Meta:
        db_table = 'masters'
        verbose_name = 'мастер'
        verbose_name_plural = 'мастера'
        constraints = [models.CheckConstraint(condition=Q(gender__in=['men', 'women', 'all']), name='masters_gender_check')]

    def __str__(self):
        return self.name or f'Мастер №{self.pk}'


class Service(models.Model):
    master = models.ForeignKey(Master, on_delete=models.CASCADE, db_column='master_id', verbose_name='Мастер')
    name = models.CharField('Услуга', max_length=80)
    price = models.IntegerField('Цена, ₸')
    duration = models.IntegerField('Длительность, мин')
    sort = models.IntegerField('Порядок', default=0, db_default=0)

    class Meta:
        db_table = 'services'
        verbose_name = 'услуга'
        verbose_name_plural = 'услуги'

    def __str__(self):
        return self.name


class WorkDay(models.Model):
    """Рабочий день мастера: строка есть = день рабочий. weekday: 0=Пн ... 6=Вс.
    Конец смены после полуночи хранится как «26:00» (= 02:00 ночи)."""

    WEEKDAYS = [(0, 'Пн'), (1, 'Вт'), (2, 'Ср'), (3, 'Чт'), (4, 'Пт'), (5, 'Сб'), (6, 'Вс')]

    master = models.ForeignKey(Master, on_delete=models.CASCADE, db_column='master_id', verbose_name='Мастер')
    weekday = models.IntegerField('День недели', choices=WEEKDAYS)
    start = models.CharField('Начало', max_length=5)
    end = models.CharField('Конец', max_length=5)
    break_start = models.CharField('Перерыв с', max_length=5, null=True, blank=True)
    break_end = models.CharField('Перерыв до', max_length=5, null=True, blank=True)
    location = models.CharField('Где принимает', max_length=200, blank=True, default='', db_default='')

    class Meta:
        db_table = 'schedule'
        verbose_name = 'рабочий день'
        verbose_name_plural = 'график работы'
        ordering = ['master', 'weekday']
        constraints = [
            models.UniqueConstraint(fields=['master', 'weekday'], name='schedule_master_weekday'),
            models.CheckConstraint(condition=Q(weekday__gte=0, weekday__lte=6), name='schedule_weekday_check'),
        ]


class DayOff(models.Model):
    master = models.ForeignKey(Master, on_delete=models.CASCADE, db_column='master_id', verbose_name='Мастер')
    date = models.CharField('Дата', max_length=10)

    class Meta:
        db_table = 'days_off'
        verbose_name = 'выходной'
        verbose_name_plural = 'выходные и отпуска'
        constraints = [models.UniqueConstraint(fields=['master', 'date'], name='days_off_master_date')]


class Booking(models.Model):
    STATUSES = [('active', 'Активна'), ('cancelled', 'Отменена'), ('done', 'Пришёл'), ('no_show', 'Не пришёл')]
    PAY_METHODS = [('cash', 'Наличные'), ('card', 'Карта'), ('kaspi', 'Kaspi')]

    master = models.ForeignKey(Master, on_delete=models.CASCADE, db_column='master_id', verbose_name='Мастер')
    client = models.ForeignKey(Account, on_delete=models.SET_NULL, null=True, blank=True, db_column='client_id', verbose_name='Клиент (аккаунт)')
    # Клиент без аккаунта (записан мастером вручную, через кассу).
    guest_name = models.CharField('Имя клиента', max_length=80, blank=True, default='', db_default='')
    guest_phone = models.CharField('Телефон клиента', max_length=15, blank=True, default='', db_default='')
    service_id = models.IntegerField('Услуга №', null=True, blank=True)
    service_name = models.CharField('Услуги', max_length=200)
    price = models.IntegerField('Цена, ₸')
    duration = models.IntegerField('Длительность, мин')
    date = models.CharField('Дата', max_length=10)
    start = models.CharField('Начало', max_length=5)
    end = models.CharField('Конец', max_length=5)
    location = models.CharField('Адрес', max_length=200, blank=True, default='', db_default='')
    note = models.CharField('Комментарий', max_length=300, blank=True, default='', db_default='')
    status = models.CharField('Статус', max_length=10, choices=STATUSES, default='active', db_default='active')
    cancelled_by = models.CharField('Кто отменил', max_length=10, null=True, blank=True)
    cancel_reason = models.CharField('Причина отмены', max_length=300, null=True, blank=True)
    cancelled_at = models.CharField('Когда отменена (UTC)', max_length=19, null=True, blank=True)
    created_at = models.CharField('Создана (UTC)', max_length=19, db_default=sql_now(), editable=False)
    # Когда мастер отправил клиенту напоминание в WhatsApp.
    reminded_at = models.CharField('Напоминание отправлено', max_length=19, null=True, blank=True)
    # Перенос записи клиентом: откуда перенесли ('YYYY-MM-DD HH:MM'), когда и сколько раз.
    moved_from = models.CharField('Перенесена с', max_length=16, null=True, blank=True)
    moved_at = models.CharField('Когда перенесена', max_length=19, null=True, blank=True)
    move_count = models.IntegerField('Переносов', default=0, db_default=0)
    # Касса: сколько клиент фактически заплатил (пусто = ещё не оплачено), чем и когда.
    paid_amount = models.IntegerField('Оплачено, ₸', null=True, blank=True)
    pay_method = models.CharField('Способ оплаты', max_length=10, choices=PAY_METHODS, null=True, blank=True)
    paid_at = models.CharField('Когда оплачено', max_length=19, null=True, blank=True)

    class Meta:
        db_table = 'bookings'
        verbose_name = 'запись'
        verbose_name_plural = 'записи'
        indexes = [
            models.Index(fields=['master', 'date'], name='idx_bookings_master_date'),
            models.Index(fields=['client'], name='idx_bookings_client'),
            models.Index(fields=['created_at'], name='idx_bookings_created'),
        ]
        constraints = [
            models.CheckConstraint(condition=Q(status__in=['active', 'cancelled', 'done', 'no_show']), name='bookings_status_check'),
        ]

    def __str__(self):
        return f'{self.date} {self.start} — {self.service_name}'


class Review(models.Model):
    booking = models.OneToOneField(Booking, on_delete=models.CASCADE, db_column='booking_id', verbose_name='Запись')
    master = models.ForeignKey(Master, on_delete=models.CASCADE, db_column='master_id', verbose_name='Мастер')
    client = models.ForeignKey(Account, on_delete=models.SET_NULL, null=True, blank=True, db_column='client_id', verbose_name='Клиент')
    rating = models.IntegerField('Оценка')
    text = models.TextField('Отзыв', blank=True, default='', db_default='')
    hidden = models.IntegerField('Скрыт', choices=YES_NO, default=0, db_default=0)
    created_at = models.CharField('Создан (UTC)', max_length=19, db_default=sql_now(), editable=False)

    class Meta:
        db_table = 'reviews'
        verbose_name = 'отзыв'
        verbose_name_plural = 'отзывы'
        indexes = [models.Index(fields=['master'], name='idx_reviews_master')]
        constraints = [models.CheckConstraint(condition=Q(rating__gte=1, rating__lte=5), name='reviews_rating_check')]


class MasterPhoto(models.Model):
    """Фото работ мастера (галерея)."""

    master = models.ForeignKey(Master, on_delete=models.CASCADE, db_column='master_id', verbose_name='Мастер')
    path = models.CharField('Файл', max_length=200)
    created_at = models.CharField('Загружено (UTC)', max_length=19, db_default=sql_now(), editable=False)

    class Meta:
        db_table = 'master_photos'
        verbose_name = 'фото работы'
        verbose_name_plural = 'фото работ'
        indexes = [models.Index(fields=['master'], name='idx_master_photos_master')]


class Favorite(models.Model):
    """Избранные мастера клиента."""

    user = models.ForeignKey(Account, on_delete=models.CASCADE, db_column='user_id', verbose_name='Клиент')
    master = models.ForeignKey(Master, on_delete=models.CASCADE, db_column='master_id', verbose_name='Мастер')
    created_at = models.CharField('Добавлен (UTC)', max_length=19, db_default=sql_now(), editable=False)

    class Meta:
        db_table = 'favorites'
        verbose_name = 'избранный мастер'
        verbose_name_plural = 'избранное'
        constraints = [models.UniqueConstraint(fields=['user', 'master'], name='favorites_user_master')]


class ClientNote(models.Model):
    """Заметка мастера (или салона) о своём клиенте.
    owner: 'm<id мастера>' — частный мастер, 's<id салона>' — салон.
    client_key: 'p<телефон>' или 'n<имя маленькими буквами>'."""

    owner = models.CharField('Чья заметка', max_length=20)
    client_key = models.CharField('Клиент', max_length=120)
    note = models.CharField('Заметка', max_length=500, blank=True, default='', db_default='')
    updated_at = models.CharField('Изменена (UTC)', max_length=19, db_default=sql_now(), editable=False)

    class Meta:
        db_table = 'client_notes'
        verbose_name = 'заметка о клиенте'
        verbose_name_plural = 'заметки о клиентах'
        constraints = [models.UniqueConstraint(fields=['owner', 'client_key'], name='client_notes_owner_key')]


class WaitlistEntry(models.Model):
    """Лист ожидания: клиент ждёт, когда у мастера освободится время в этот день."""

    client = models.ForeignKey(Account, on_delete=models.CASCADE, db_column='client_id', verbose_name='Клиент')
    master = models.ForeignKey(Master, on_delete=models.CASCADE, db_column='master_id', verbose_name='Мастер')
    date = models.CharField('Дата', max_length=10)
    service_ids = models.CharField('Услуги №', max_length=100, blank=True, default='', db_default='')
    duration = models.IntegerField('Длительность, мин')
    created_at = models.CharField('Создано (UTC)', max_length=19, db_default=sql_now(), editable=False)

    class Meta:
        db_table = 'waitlist'
        verbose_name = 'ожидание'
        verbose_name_plural = 'лист ожидания'
        indexes = [models.Index(fields=['master', 'date'], name='idx_waitlist_master_date')]
        constraints = [models.UniqueConstraint(fields=['client', 'master', 'date'], name='waitlist_client_master_date')]


class Expense(models.Model):
    """Расход в кассе (аренда, материалы ...). owner — как у заметок; master — если расход одного мастера."""

    CATEGORIES = [('rent', 'Аренда'), ('materials', 'Материалы'), ('salary', 'Зарплата'), ('utilities', 'Коммунальные'), ('other', 'Другое')]

    owner = models.CharField('Чей расход', max_length=20)
    master = models.ForeignKey(Master, on_delete=models.SET_NULL, null=True, blank=True, db_column='master_id', verbose_name='Мастер')
    date = models.CharField('Дата', max_length=10)
    amount = models.IntegerField('Сумма, ₸')
    category = models.CharField('Статья', max_length=20, choices=CATEGORIES)
    note = models.CharField('Комментарий', max_length=200, blank=True, default='', db_default='')
    created_at = models.CharField('Создан (UTC)', max_length=19, db_default=sql_now(), editable=False)

    class Meta:
        db_table = 'expenses'
        verbose_name = 'расход'
        verbose_name_plural = 'расходы'
        indexes = [models.Index(fields=['owner', 'date'], name='idx_expenses_owner_date')]


class Setting(models.Model):
    """Настройки, которые суперадмин меняет в приложении (вход через Google, объявление)."""

    key = models.CharField('Настройка', max_length=50, primary_key=True)
    value = models.TextField('Значение', blank=True, default='', db_default='')

    class Meta:
        db_table = 'settings'
        verbose_name = 'настройка'
        verbose_name_plural = 'настройки'

    def __str__(self):
        return self.key
