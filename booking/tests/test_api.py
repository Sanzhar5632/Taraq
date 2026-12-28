"""Основные сценарии: регистрация, вход, одобрение, профиль мастера, запись, отмена, отзывы, салон, фото, пароли."""
import base64
import sqlite3
import tempfile
from pathlib import Path


from booking.backup import backup_dir, backup_now
from booking.util import add_days, weekday_of

from .helpers import PNG_1PX, ApiTestCase, grid, ms

# «Сейчас» для тестов: 2027-03-01 (понедельник) 08:00 по Шымкенту (= 03:00 UTC)
START = ms('2027-03-01T03:00:00')
TODAY = '2027-03-01'
TOMORROW = '2027-03-02'


class MainScenario(ApiTestCase):
    now = START

    def step_01_setup(self):
        """Первый запуск: создание суперадмина."""
        self.assertIs(self.get('/api/setup').data['needed'], True)
        r = self.post('/api/setup', {'name': 'Админ', 'phone': '+7 700 000 00 00', 'password': 'admin123'})
        self.assertEqual(r.status, 200)
        self.admin = r.data['token']
        self.assertEqual(r.data['me']['user']['role'], 'admin')
        self.assertIs(self.get('/api/setup').data['needed'], False)
        self.assertEqual(self.post('/api/setup', {'name': 'X', 'phone': '77000000001', 'password': 'admin123'}).status, 403)

    def step_02_time(self):
        """Время сервера — по Шымкенту."""
        self.assertEqual(self.get('/api/time').data, {'date': TODAY, 'minutes': 8 * 60})

    def step_03_register(self):
        """Регистрация: проверки и роли."""
        self.assertEqual(self.post('/api/register', {'role': 'client', 'name': 'А', 'phone': '123', 'password': 'secret1'}).data['error'], 'bad_phone')
        self.assertEqual(self.post('/api/register', {'role': 'client', 'name': 'А', 'phone': '87011111111', 'password': '123'}).data['error'], 'short_password')
        self.assertEqual(self.post('/api/register', {'role': 'admin', 'name': 'А', 'phone': '87011111111', 'password': 'secret1'}).data['error'], 'bad_role')
        c1 = self.post('/api/register', {'role': 'client', 'name': 'Айгерим Ахметова', 'phone': '8 701 111 11 11', 'password': 'secret1'})
        self.assertEqual(c1.status, 200)
        self.assertEqual(c1.data['me']['user']['phone'], '77011111111')
        self.client1 = c1.data['token']
        # тот же номер в другом формате — занят
        self.assertEqual(self.post('/api/register', {'role': 'client', 'name': 'B', 'phone': '+7(701)111-11-11', 'password': 'secret1'}).status, 409)
        self.client2 = self.post('/api/register', {'role': 'client', 'name': 'Бекзат', 'phone': '77012222222', 'password': 'secret2'}).data['token']
        m = self.post('/api/register', {'role': 'master', 'name': 'Тимур', 'phone': '77013333333', 'password': 'master1'})
        self.assertEqual(m.data['me']['user']['status'], 'pending')
        self.master = m.data['token']
        self.master_user_id = m.data['me']['user']['id']
        self.master_id = m.data['me']['master_id']
        self.assertTrue(self.master_id)
        s = self.post('/api/register', {'role': 'salon', 'name': 'Салон Шарм', 'phone': '77014444444', 'password': 'salon12'})
        self.salon = s.data['token']
        self.salon_user_id = s.data['me']['user']['id']

    def step_04_login(self):
        """Вход по телефону в любом формате, неверный пароль."""
        self.assertEqual(self.post('/api/login', {'phone': '8 (701) 111-11-11', 'password': 'secret1'}).status, 200)
        bad = self.post('/api/login', {'phone': '77011111111', 'password': 'wrong'})
        self.assertEqual(bad.status, 401)
        self.assertEqual(bad.data['error'], 'bad_credentials')
        # Пароль, вставленный из буфера обмена с пробелом в конце, всё равно подходит.
        self.assertEqual(self.post('/api/login', {'phone': '77011111111', 'password': ' secret1 '}).status, 200)
        self.assertEqual(self.post('/api/login', {'phone': '77011111111', 'password': 'secret'}).status, 401)

    def step_05_pending_master(self):
        """Мастер на проверке не может заполнять профиль."""
        self.assertEqual(self.get('/api/panel', self.master).data['status'], 'pending')
        r = self.put(f'/api/manage/masters/{self.master_id}', {'name': 'X'}, self.master)
        self.assertEqual(r.status, 403)
        self.assertEqual(r.data['error'], 'account_pending')

    def step_06_admin_only(self):
        """Доступ к админке только у суперадмина."""
        self.assertEqual(self.get('/api/admin/stats', self.client1).status, 403)
        self.assertEqual(self.get('/api/admin/stats', self.master).status, 403)
        self.assertEqual(self.get('/api/admin/stats').status, 401)
        self.assertEqual(self.get('/api/admin/stats', self.admin).data['pending'], 2)

    def step_07_approve(self):
        """Админ одобряет мастера, отклоняет и потом одобряет салон."""
        self.assertEqual(len(self.get('/api/admin/providers?status=pending', self.admin).data), 2)
        self.assertEqual(self.post(f'/api/admin/users/{self.master_user_id}/approve', {}, self.admin).status, 200)
        self.post(f'/api/admin/users/{self.salon_user_id}/reject', {'reason': 'Нет адреса'}, self.admin)
        p = self.get('/api/panel', self.salon).data
        self.assertEqual(p['status'], 'rejected')
        self.assertEqual(p['reject_reason'], 'Нет адреса')
        # салон подаёт заявку заново
        self.assertEqual(self.post('/api/me/reapply', {}, self.salon).data['user']['status'], 'pending')
        self.post(f'/api/admin/users/{self.salon_user_id}/approve', {}, self.admin)
        p = self.get('/api/panel', self.salon).data
        self.assertEqual(p['status'], 'active')
        self.assertEqual(p['kind'], 'salon')

    def step_08_master_profile(self):
        """Мастер заполняет профиль, услуги, график — и становится виден."""
        self.assertIs(self.get('/api/panel', self.master).data['master']['visible'], False)
        # до заполнения клиенты его не видят
        self.assertEqual(len(self.get('/api/masters').data['masters']), 0)
        self.assertEqual(self.get(f'/api/masters/{self.master_id}').status, 404)
        r = self.put(f'/api/manage/masters/{self.master_id}', {
            'name': 'Тимур', 'phone': '87013333333', 'whatsapp': '', 'city': 'Шымкент', 'address': 'ул. Байтурсынова 10',
            'map_url': 'javascript:alert(1)', 'gender': 'men',
        }, self.master)
        self.assertEqual(r.data['error'], 'bad_url')
        r = self.put(f'/api/manage/masters/{self.master_id}', {
            'name': 'Тимур', 'phone': '87013333333', 'city': 'Шымкент', 'address': 'ул. Байтурсынова 10', 'map_url': 'https://2gis.kz/x',
            'gender': 'men', 'description': 'Мужские стрижки',
        }, self.master)
        self.assertEqual(r.status, 200)
        self.assertIs(r.data['checklist']['profile'], True)
        r = self.put(f'/api/manage/masters/{self.master_id}/services', {'services': [
            {'name': 'Мужская стрижка', 'price': 3000, 'duration': 60},
            {'name': 'Борода', 'price': 1500, 'duration': 30},
        ]}, self.master)
        self.assertEqual(len(r.data['services']), 2)
        self.svc_haircut = r.data['services'][0]['id']
        self.svc_beard = r.data['services'][1]['id']
        # неправильные часы
        url = f'/api/manage/masters/{self.master_id}/schedule'
        self.assertEqual(self.put(url, {'days': [{'weekday': 0, 'start': '18:00', 'end': '09:00'}]}, self.master).data['error'], 'bad_hours')
        r = self.put(url, {'days': [{'weekday': 0, 'start': '09:00', 'end': '18:00', 'break_start': '08:00', 'break_end': '10:00'}]}, self.master)
        self.assertEqual(r.data['error'], 'bad_break')
        # Пн–Пт 09:00–18:00, перерыв 13:00–14:00; во вторник работает в другом месте; суббота до 14:00
        days = [{'weekday': wd, 'start': '09:00', 'end': '18:00', 'break_start': '13:00', 'break_end': '14:00',
                 'location': 'Сайрам, ул. Юлдашева 5' if wd == 1 else ''} for wd in range(5)]
        days.append({'weekday': 5, 'start': '10:00', 'end': '14:00'})
        r = self.put(url, {'days': days}, self.master)
        self.assertEqual(r.status, 200)
        self.assertIs(r.data['visible'], True)
        lst = self.get('/api/masters').data['masters']
        self.assertEqual(len(lst), 1)
        self.assertEqual(lst[0]['min_price'], 1500)
        # Сейчас 08:00 понедельника, мастер начинает в 09:00
        self.assertEqual(lst[0]['next_free'], {'date': TODAY, 'time': '09:00'})

    def step_09_public_profile(self):
        """Публичный профиль не показывает телефон мастера."""
        r = self.get(f'/api/masters/{self.master_id}')
        self.assertEqual(r.status, 200)
        self.assertNotIn('phone', r.data['master'])
        self.assertEqual(len(r.data['schedule']), 6)

    def step_10_slots(self):
        """Слоты: перерыв скрыт, место работы по дням."""
        r = self.get(f'/api/masters/{self.master_id}/slots?date={TOMORROW}&service={self.svc_haircut}')
        self.assertIs(r.data['working'], True)
        # услуга 60 мин, шаг 15 мин: 09:00..12:00 и 14:00..17:00, без 12:15..13:45 (перерыв 13–14)
        self.assertEqual([s['time'] for s in r.data['slots']], grid(9 * 60, 12 * 60) + grid(14 * 60, 17 * 60))
        # несколько услуг сразу: длительность складывается
        both = self.get(f'/api/masters/{self.master_id}/slots?date={TOMORROW}&services={self.svc_haircut},{self.svc_beard}').data
        self.assertEqual(both['slots'][-1]['time'], '16:30')
        self.assertEqual(r.data['location'], 'Сайрам, ул. Юлдашева 5')  # вторник
        mon = self.get(f'/api/masters/{self.master_id}/slots?date={add_days(TODAY, 7)}&service={self.svc_haircut}').data
        self.assertEqual(mon['location'], 'ул. Байтурсынова 10')
        self.assertEqual(weekday_of(add_days(TODAY, 6)), 6)
        sun = self.get(f'/api/masters/{self.master_id}/slots?date={add_days(TODAY, 6)}&service={self.svc_haircut}').data
        self.assertIs(sun['working'], False)

    def book(self, token, time, svc=None, date=TOMORROW, **extra):
        return self.post('/api/bookings', {'masterId': self.master_id, 'serviceId': svc or self.svc_haircut, 'date': date, 'time': time, **extra}, token)

    def step_11_booking(self):
        """Бронирование: занятое время видно другим и не бронируется повторно."""
        self.assertEqual(self.book(self.master, '10:00').status, 403)  # мастер не может записываться как клиент
        self.assertEqual(self.book(None, '10:00').status, 401)  # без входа нельзя
        b = self.book(self.client1, '10:00', note='Коротко')
        self.assertEqual(b.status, 200)
        self.assertEqual(b.data['booking']['end'], '11:00')
        self.assertEqual(b.data['booking']['phone'], '77013333333')  # после записи клиент видит телефон
        self.assertEqual(b.data['booking']['whatsapp'], '77013333333')
        self.assertEqual(b.data['booking']['location'], 'Сайрам, ул. Юлдашева 5')
        self.booking1 = b.data['booking']['id']
        slots = self.get(f'/api/masters/{self.master_id}/slots?date={TOMORROW}&service={self.svc_haircut}', self.client2).data['slots']
        free = {s['time']: s['free'] for s in slots}
        self.assertIs(free['09:00'], True)  # 09:00–10:00 не пересекается
        self.assertIs(free['09:30'], False)  # пересекается с 10:00–11:00
        self.assertIs(free['10:00'], False)
        self.assertIs(free['10:30'], False)
        self.assertIs(free['11:00'], True)  # если кто-то занял 10:00, можно на 11:00
        dup = self.book(self.client2, '10:30')
        self.assertEqual(dup.status, 409)
        self.assertEqual(dup.data['error'], 'slot_taken')
        ok = self.book(self.client2, '11:00', svc=self.svc_beard)
        self.assertEqual(ok.status, 200)
        self.booking2 = ok.data['booking']['id']

    def step_12_bad_times(self):
        """Нельзя записаться в прошлое, в выходной, в перерыв, слишком далеко."""
        self.assertEqual(self.book(self.client2, '10:00', date=add_days(TODAY, -1)).data['error'], 'bad_date')
        self.assertEqual(self.book(self.client2, '10:00', date=add_days(TODAY, 6)).data['error'], 'slot_taken')
        self.assertEqual(self.book(self.client2, '13:00').data['error'], 'slot_taken')
        self.assertEqual(self.book(self.client2, '10:00', date=add_days(TODAY, 40)).data['error'], 'bad_date')

    def step_13_limit(self):
        """Лимит активных записей у клиента (у client2 уже 1 запись, лимит 3)."""
        for t in ('14:00', '15:00'):
            self.assertEqual(self.book(self.client2, t).status, 200)
        r = self.book(self.client2, '16:00')
        self.assertEqual(r.data['error'], 'too_many_bookings')
        self.assertEqual(r.data['max'], 3)

    def step_14_day_off(self):
        """Выходной день (отгул) закрывает запись."""
        d = add_days(TODAY, 2)  # среда
        self.assertEqual(self.post(f'/api/manage/masters/{self.master_id}/daysoff', {'date': d}, self.master).status, 200)
        url = f'/api/masters/{self.master_id}/slots?date={d}&service={self.svc_haircut}'
        self.assertIs(self.get(url).data['working'], False)
        self.delete(f'/api/manage/masters/{self.master_id}/daysoff/{d}', self.master)
        self.assertIs(self.get(url).data['working'], True)

    def step_15_cancel(self):
        """Отмена клиентом освобождает время; чужую запись отменить нельзя."""
        self.assertEqual(self.post(f'/api/bookings/{self.booking1}/cancel', {}, self.client2).status, 404)
        self.assertEqual(self.post(f'/api/bookings/{self.booking1}/cancel', {'reason': 'Заболел'}, self.client1).status, 200)
        slots = self.get(f'/api/masters/{self.master_id}/slots?date={TOMORROW}&service={self.svc_haircut}').data['slots']
        self.assertIs(next(s for s in slots if s['time'] == '10:00')['free'], True)
        self.assertEqual(self.post(f'/api/bookings/{self.booking1}/cancel', {}, self.client1).data['error'], 'cannot_cancel')
        my = self.get('/api/my/bookings', self.client1).data['bookings']
        self.assertEqual(my[0]['status'], 'cancelled')
        self.assertEqual(my[0]['cancelled_by'], 'client')

    def step_16_master_sees(self):
        """Мастер видит записи с телефоном клиента, может добавить запись вручную."""
        r = self.get(f'/api/manage/bookings?master={self.master_id}&scope=upcoming', self.master).data
        b2 = next(b for b in r['bookings'] if b['id'] == self.booking2)
        self.assertEqual(b2['client_name'], 'Бекзат')
        self.assertEqual(b2['client_phone'], '77012222222')
        manual = self.post(f'/api/manage/masters/{self.master_id}/bookings', {
            'serviceId': self.svc_haircut, 'date': TOMORROW, 'time': '09:00', 'clientName': 'Дедушка Ерлан', 'clientPhone': '87015555555',
        }, self.master)
        self.assertEqual(manual.status, 200)
        slots = self.get(f'/api/masters/{self.master_id}/slots?date={TOMORROW}&service={self.svc_beard}').data['slots']
        self.assertIs(next(s for s in slots if s['time'] == '09:00')['free'], False)
        # чужой мастер/клиент не может управлять
        self.assertEqual(self.get(f'/api/manage/masters/{self.master_id}', self.client1).status, 403)
        self.assertEqual(self.get(f'/api/manage/masters/{self.master_id}', self.salon).status, 404)

    def step_17_review(self):
        """Отзыв — только после визита и один раз."""
        url = f'/api/bookings/{self.booking2}/review'
        self.assertEqual(self.post(url, {'rating': 5, 'text': 'Отлично'}, self.client2).data['error'], 'cannot_review_yet')
        self.now = START + 2 * 86400000  # перематываем время на послезавтра
        try:
            b = next(x for x in self.get('/api/my/bookings', self.client2).data['bookings'] if x['id'] == self.booking2)
            self.assertEqual(b['status'], 'done')
            self.assertIs(b['can_review'], True)
            self.assertIs(b['can_cancel'], False)
            # отменить прошедшую запись нельзя
            self.assertEqual(self.post(f'/api/bookings/{self.booking2}/cancel', {}, self.client2).data['error'], 'too_late_to_cancel')
            self.assertEqual(self.post(url, {'rating': 9}, self.client2).data['error'], 'bad_rating')
            self.assertEqual(self.post(url, {'rating': 5, 'text': 'Отлично'}, self.client2).status, 200)
            self.assertEqual(self.post(url, {'rating': 4}, self.client2).data['error'], 'already_reviewed')
            prof = self.get(f'/api/masters/{self.master_id}').data
            self.assertEqual(prof['rating'], 5)
            self.assertIsInstance(prof['rating'], int)  # 5, а не 5.0 — как раньше
            self.assertEqual(prof['reviews'], 1)
            self.assertEqual(prof['review_list'][0]['client_name'], 'Бекзат')
            # админ скрывает отзыв
            rv = self.get('/api/admin/reviews', self.admin).data
            self.post(f"/api/admin/reviews/{rv[0]['id']}/hidden", {'hidden': True}, self.admin)
            hidden = self.get(f'/api/masters/{self.master_id}').data
            self.assertEqual(len(hidden['review_list']), 0)
            self.assertEqual(hidden['reviews'], 0)
        finally:
            self.now = START

    def step_18_salon(self):
        """Салон: добавляет мастеров, мастер берёт адрес и телефон салона."""
        r = self.put('/api/panel/salon', {'name': 'Салон Шарм', 'phone': '87014444444', 'city': 'Сайрам', 'address': 'ул. Кожанова 1'}, self.salon)
        self.assertEqual(r.status, 200)
        mid = self.post('/api/panel/masters', {'name': 'Гульнара'}, self.salon).data['id']
        self.salon_master = mid
        r = self.put(f'/api/manage/masters/{mid}', {'name': 'Гульнара', 'gender': 'women'}, self.salon)
        self.assertIs(r.data['checklist']['profile'], True)  # телефон/адрес взяты из салона
        self.put(f'/api/manage/masters/{mid}/services', {'services': [{'name': 'Женская стрижка', 'price': 5000, 'duration': 90}]}, self.salon)
        self.put(f'/api/manage/masters/{mid}/schedule', {'days': [{'weekday': 1, 'start': '10:00', 'end': '20:00'}]}, self.salon)
        lst = self.get('/api/masters?city=сайрам').data['masters']
        self.assertEqual(len(lst), 1)
        self.assertEqual(lst[0]['salon_name'], 'Салон Шарм')
        self.assertEqual(len(self.get('/api/masters?gender=women').data['masters']), 1)
        self.assertEqual(len(self.get('/api/masters?gender=men').data['masters']), 1)
        self.assertEqual(len(self.get('/api/masters?q=борода').data['masters']), 1)
        self.assertEqual(self.get('/api/cities').data, ['Сайрам', 'Шымкент'])
        # запись к мастеру салона: в контактах — телефон салона
        svc = self.get(f'/api/masters/{mid}').data['services'][0]['id']
        b = self.post('/api/bookings', {'masterId': mid, 'serviceId': svc, 'date': TOMORROW, 'time': '10:00'}, self.client1).data
        self.assertEqual(b['booking']['phone'], '77014444444')
        self.assertEqual(b['booking']['location'], 'ул. Кожанова 1')
        # мастера с будущими записями удалить нельзя
        self.assertEqual(self.post(f'/api/panel/masters/{mid}/remove', {}, self.salon).data['error'], 'has_future_bookings')
        # салон видит все записи салона
        self.assertEqual(len(self.get('/api/manage/bookings?master=all&scope=upcoming', self.salon).data['bookings']), 1)
        # частный мастер не может управлять мастером салона
        self.assertEqual(self.get(f'/api/manage/masters/{mid}', self.master).status, 404)

    def step_19_block(self):
        """Блокировка: заблокированный мастер скрыт, клиент не может записаться."""
        self.post(f'/api/admin/users/{self.master_user_id}/block', {}, self.admin)
        self.assertEqual(len(self.get('/api/masters').data['masters']), 1)
        self.post(f'/api/admin/users/{self.master_user_id}/unblock', {}, self.admin)
        self.assertEqual(len(self.get('/api/masters').data['masters']), 2)
        clients = self.get('/api/admin/clients?q=айгерим', self.admin).data
        self.assertEqual(len(clients), 1)
        self.post(f"/api/admin/users/{clients[0]['id']}/block", {}, self.admin)
        self.assertEqual(self.book(self.client1, '16:00').data['error'], 'account_blocked')
        self.post(f"/api/admin/users/{clients[0]['id']}/unblock", {}, self.admin)

    def step_20_hidden_master(self):
        """Мастер в отпуске (скрыт) не виден."""
        self.post(f'/api/manage/masters/{self.master_id}/active', {'active': False}, self.master)
        self.assertEqual(len(self.get('/api/masters').data['masters']), 1)
        self.post(f'/api/manage/masters/{self.master_id}/active', {'active': True}, self.master)

    def step_21_photo(self):
        """Фото: принимается только картинка."""
        url = f'/api/manage/masters/{self.master_id}/photo'
        fake = 'data:image/png;base64,' + base64.b64encode(b'hello').decode()
        self.assertEqual(self.post(url, {'dataUrl': fake}, self.master).data['error'], 'bad_image')
        ok = self.post(url, {'dataUrl': 'data:image/png;base64,' + PNG_1PX}, self.master)
        self.assertEqual(ok.status, 200)
        img = self.fetch(ok.data['photo'])
        self.assertEqual(img.status_code, 200)
        self.assertEqual(img['Content-Type'], 'image/png')

    def step_22_static(self):
        """Файлы приложения: защита от выхода из папки."""
        self.assertEqual(self.fetch('/..%2fserver%2fconfig.js').status_code, 404)
        self.assertEqual(self.fetch('/uploads/..%2f..%2fmanage.py').status_code, 404)
        self.assertEqual(self.fetch('/%2e%2e/manage.py').status_code, 404)

    def step_23_password(self):
        """Смена пароля и выход."""
        t = self.login('77012222222', 'secret2')
        self.assertEqual(self.post('/api/me/password', {'old': 'nope', 'new': 'newpass1'}, t).data['error'], 'wrong_password')
        self.assertEqual(self.post('/api/me/password', {'old': 'secret2', 'new': 'newpass1'}, t).status, 200)
        self.assertEqual(self.get('/api/me', self.client2).status, 401)  # старая сессия удалена
        self.assertEqual(self.get('/api/me', t).status, 200)
        self.post('/api/logout', {}, t)
        self.assertEqual(self.get('/api/me', t).status, 401)

    def step_24_gallery(self):
        """Фото работ: до 12 штук, видны клиентам, удаляются вместе с файлом."""
        data_url = 'data:image/png;base64,' + PNG_1PX
        url = f'/api/manage/masters/{self.master_id}/gallery'
        self.assertEqual(self.post(url, {'dataUrl': data_url}, self.client1).status, 403)
        self.assertEqual(self.post(url, {'dataUrl': data_url}).status, 401)
        bad = 'data:image/png;base64,' + base64.b64encode(b'hi').decode()
        self.assertEqual(self.post(url, {'dataUrl': bad}, self.master).data['error'], 'bad_image')
        for _ in range(12):
            last = self.post(url, {'dataUrl': data_url}, self.master)
        self.assertEqual(last.status, 200)
        self.assertEqual(len(last.data['gallery']), 12)
        full = self.post(url, {'dataUrl': data_url}, self.master).data
        self.assertEqual(full['error'], 'gallery_full')
        self.assertEqual(full['max'], 12)
        pub = self.get(f'/api/masters/{self.master_id}').data
        self.assertEqual(len(pub['gallery']), 12)
        first = pub['gallery'][0]
        self.assertEqual(self.fetch(first['url']).status_code, 200)
        self.assertEqual(self.get(f'/api/manage/masters/{self.master_id}', self.master).data['gallery_max'], 12)
        # удалить может только владелец
        self.assertEqual(self.delete(f"{url}/{first['id']}", self.client1).status, 403)
        self.assertEqual(len(self.delete(f"{url}/{first['id']}", self.master).data['gallery']), 11)
        self.assertEqual(self.delete(f"{url}/{first['id']}", self.master).status, 404)
        self.assertEqual(self.fetch(first['url']).status_code, 404)

    def step_25_reset_password(self):
        """Сброс пароля админом: временный пароль, обязательная смена."""
        self.assertEqual(self.get('/api/support').data['whatsapp'], '77000000000')
        url = f'/api/admin/users/{self.master_user_id}/reset_password'
        self.assertEqual(self.post(url, {}, self.client1).status, 403)
        r = self.post(url, {}, self.admin)
        self.assertEqual(r.status, 200)
        self.assertRegex(r.data['password'], r'^\d{8}$')
        self.assertEqual(r.data['phone'], '77013333333')
        # старые входы закрыты, старый пароль не работает
        self.assertEqual(self.get('/api/me', self.master).status, 401)
        self.assertEqual(self.post('/api/login', {'phone': '77013333333', 'password': 'master1'}).status, 401)
        login = self.post('/api/login', {'phone': '77013333333', 'password': r.data['password']})
        self.assertEqual(login.status, 200)
        self.assertIs(login.data['me']['user']['must_change_password'], True)
        tok = login.data['token']
        # старый пароль не спрашиваем, но новый не может совпадать с временным
        self.assertEqual(self.post('/api/me/password', {'new': r.data['password']}, tok).data['error'], 'same_password')
        self.assertEqual(self.post('/api/me/password', {'new': '123'}, tok).data['error'], 'short_password')
        self.assertEqual(self.post('/api/me/password', {'new': 'master2'}, tok).status, 200)
        self.assertIs(self.get('/api/me', tok).data['user']['must_change_password'], False)
        # теперь при смене пароля снова нужен текущий
        self.assertEqual(self.post('/api/me/password', {'new': 'master3'}, tok).data['error'], 'wrong_password')
        self.assertEqual(self.post('/api/login', {'phone': '77013333333', 'password': r.data['password']}).status, 401)
        self.assertEqual(self.post('/api/login', {'phone': '77013333333', 'password': 'master2'}).status, 200)
        self.master = tok

    def step_26_invite(self):
        """Админ приглашает мастера: аккаунт сразу одобрен, вход по временному паролю."""
        body = {'role': 'master', 'name': 'Ерлан', 'phone': '8 701 555 55 55'}
        self.assertEqual(self.post('/api/admin/invite', body, self.client1).status, 403)
        self.assertEqual(self.post('/api/admin/invite', {**body, 'role': 'client'}, self.admin).data['error'], 'bad_role')
        self.assertEqual(self.post('/api/admin/invite', {**body, 'phone': '77013333333'}, self.admin).status, 409)
        r = self.post('/api/admin/invite', body, self.admin)
        self.assertEqual(r.status, 200)
        self.assertRegex(r.data['password'], r'^[0-9]{8}$')
        self.assertEqual(r.data['phone'], '77015555555')
        self.assertIsInstance(r.data['url'], str)
        login = self.post('/api/login', {'phone': '77015555555', 'password': r.data['password']}).data
        self.assertEqual(login['me']['user']['status'], 'active')
        self.assertIs(login['me']['user']['must_change_password'], True)
        self.erlan = login['token']
        self.erlan_id = login['me']['master_id']
        self.assertEqual(self.post('/api/me/password', {'new': 'erlan123'}, self.erlan).status, 200)
        # сразу может заполнять профиль (заявка не нужна)
        r = self.put(f'/api/manage/masters/{self.erlan_id}', {'name': 'Ерлан', 'phone': '77015555555', 'city': 'Сайрам', 'address': 'ул. Ленина 1', 'gender': 'all'}, self.erlan)
        self.assertEqual(r.status, 200)
        sv = self.put(f'/api/manage/masters/{self.erlan_id}/services', {'services': [{'name': 'Стрижка', 'price': 2000, 'duration': 30}]}, self.erlan)
        self.erlan_svc = sv.data['services'][0]['id']
        days = [{'weekday': wd, 'start': '09:00', 'end': '18:00'} for wd in range(7)]
        self.assertIs(self.put(f'/api/manage/masters/{self.erlan_id}/schedule', {'days': days}, self.erlan).data['visible'], True)
        # салон тоже можно пригласить
        salon = self.post('/api/admin/invite', {'role': 'salon', 'name': 'Салон Арай', 'phone': '77016666666'}, self.admin)
        self.assertEqual(salon.status, 200)
        sl = self.post('/api/login', {'phone': '77016666666', 'password': salon.data['password']}).data
        self.assertTrue(sl['me']['salon_id'])

    def step_27_remind_and_stats(self):
        """Напоминание клиенту и статистика мастера."""
        def mk(date, time, name, phone):
            return self.post(f'/api/manage/masters/{self.erlan_id}/bookings',
                             {'serviceId': self.erlan_svc, 'date': date, 'time': time, 'clientName': name, 'clientPhone': phone}, self.erlan).data['id']

        b1 = mk(TODAY, '09:00', 'Алия', '77017777777')
        b2 = mk(TODAY, '10:00', 'Марат', '77018888888')
        b3 = mk(TOMORROW, '09:00', 'Данияр', '77019999999')
        b4 = mk('2027-03-20', '09:00', 'Сауле', '77011234567')
        b5 = mk('2027-03-21', '09:00', 'Без телефона', '')
        self.assertTrue(b1 and b2 and b3 and b4 and b5)

        def listing(scope='upcoming'):
            lst = self.get(f'/api/manage/bookings?master={self.erlan_id}&scope={scope}', self.erlan).data['bookings']
            return {x['id']: x for x in lst}

        lst = listing()
        self.assertIs(lst[b4]['can_remind'], True)
        self.assertIs(lst[b4]['reminded'], False)
        self.assertIs(lst[b5]['can_remind'], False)  # нет телефона
        self.assertEqual(self.post(f'/api/bookings/{b4}/reminded', {}, self.client1).status, 403)
        self.assertEqual(self.post(f'/api/bookings/{b4}/reminded', {}, self.erlan).status, 200)
        self.assertIs(listing()[b4]['reminded'], True)

        self.now = START + 3 * 3600000  # время идёт: 11:00, записи на 09:00 и 10:00 уже прошли
        try:
            self.post(f'/api/bookings/{b2}/status', {'status': 'no_show'}, self.erlan)
            self.post(f'/api/bookings/{b3}/cancel', {'reason': 'заболел'}, self.erlan)
            self.assertIs(listing('today')[b1]['can_remind'], False)  # уже прошла
            self.assertEqual(self.get(f'/api/manage/stats?master={self.erlan_id}', self.client1).status, 403)
            self.assertEqual(self.get(f'/api/manage/stats?master={self.master_id}', self.erlan).status, 404)  # чужой мастер
            st = self.get(f'/api/manage/stats?master={self.erlan_id}', self.erlan).data
            self.assertEqual([st['week']['from'], st['week']['to']], ['2027-03-01', '2027-03-07'])
            self.assertEqual([st['month']['from'], st['month']['to']], ['2027-03-01', '2027-03-31'])
            self.assertEqual([st['prev_month']['from'], st['prev_month']['to']], ['2027-02-01', '2027-02-28'])

            def pick(x):
                return {k: x[k] for k in ('visits', 'revenue', 'no_show', 'cancelled', 'upcoming')}

            self.assertEqual(pick(st['week']), {'visits': 1, 'revenue': 2000, 'no_show': 1, 'cancelled': 1, 'upcoming': 0})
            self.assertEqual(pick(st['month']), {'visits': 1, 'revenue': 2000, 'no_show': 1, 'cancelled': 1, 'upcoming': 2})
            self.assertEqual(st['month']['upcoming_revenue'], 4000)
            self.assertEqual(st['month']['services'], [{'name': 'Стрижка', 'count': 1}])
            self.assertEqual(pick(st['prev_month']), {'visits': 0, 'revenue': 0, 'no_show': 0, 'cancelled': 0, 'upcoming': 0})
            self.assertEqual(st['month']['masters'], [])  # один мастер — без разбивки
            # у админа по всем мастерам есть разбивка
            every = self.get('/api/manage/stats?master=all', self.admin).data
            self.assertTrue(any(m['name'] == 'Ерлан' and m['revenue'] == 2000 for m in every['month']['masters']))
        finally:
            self.now = START


class BackupTest(ApiTestCase):
    def test_backups(self):
        """Резервные копии: раз в день, хранятся последние, копия целая."""
        with tempfile.TemporaryDirectory() as tmp:
            db_file = Path(tmp) / 'test.db'
            con = sqlite3.connect(db_file)
            con.execute('CREATE TABLE users (phone TEXT)')
            con.execute("INSERT INTO users VALUES ('77015555555')")
            con.commit()
            con.close()
            uploads = Path(tmp) / 'uploads'
            uploads.mkdir()
            (uploads / 'photo-test.jpg').write_text('x')
            first = backup_now(db_file, uploads, keep=3, date='2027-03-01')
            self.assertTrue(first and Path(first).exists())
            self.assertIsNone(backup_now(db_file, uploads, keep=3, date='2027-03-01'))  # за этот день уже есть
            for d in ('2027-03-02', '2027-03-03', '2027-03-04', '2027-03-05'):
                backup_now(db_file, uploads, keep=3, date=d)
            files = sorted(n.name for n in backup_dir(db_file).iterdir() if n.suffix == '.db')
            self.assertEqual(files, ['test-2027-03-03.db', 'test-2027-03-04.db', 'test-2027-03-05.db'])
            self.assertTrue((backup_dir(db_file) / 'uploads' / 'photo-test.jpg').exists())
            copy = sqlite3.connect(backup_dir(db_file) / files[2])
            n = copy.execute("SELECT COUNT(*) FROM users WHERE phone = '77015555555'").fetchone()[0]
            copy.close()
            self.assertEqual(n, 1)
