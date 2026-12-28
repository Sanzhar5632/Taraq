"""Админ-панель Django (/admin): просмотр и правка всех таблиц. Вход — номер и пароль суперадмина Taraq."""
from django import forms
from django.contrib import admin
from django.contrib.admin.forms import AdminAuthenticationForm
from django.contrib.auth.models import Group, User

from .models import (
    Account, Booking, ClientNote, DayOff, Expense, Favorite, Master, MasterPhoto, Review, Salon, Service, Setting,
    WaitlistEntry, WorkDay,
)


class PhoneLoginForm(AdminAuthenticationForm):
    username = forms.CharField(label='Телефон суперадмина', max_length=30, widget=forms.TextInput(attrs={'autofocus': True}))


admin.site.login_form = PhoneLoginForm
admin.site.site_header = 'Taraq — админ-панель'
admin.site.site_title = 'Taraq'
admin.site.index_title = 'Все данные приложения'
admin.site.site_url = '/'

# Служебные таблицы Django не показываем, чтобы не путаться.
admin.site.unregister(Group)
admin.site.unregister(User)


@admin.register(Account)
class AccountAdmin(admin.ModelAdmin):
    list_display = ('name', 'phone', 'role', 'status', 'created_at')
    list_filter = ('role', 'status')
    search_fields = ('name', 'phone', 'email', 'admin_note')
    ordering = ('-id',)
    # Пароль хранится зашифрованным; сбросить его можно в приложении (Админка → человек → «Сбросить пароль»).
    exclude = ('pass_hash',)
    readonly_fields = ('created_at', 'google_sub')


class MasterInline(admin.TabularInline):
    model = Master
    fields = ('name', 'phone', 'gender', 'active', 'removed')
    extra = 0
    show_change_link = True


@admin.register(Salon)
class SalonAdmin(admin.ModelAdmin):
    list_display = ('name', 'city', 'address', 'phone', 'owner')
    search_fields = ('name', 'city', 'address', 'phone')
    list_select_related = ('owner',)
    autocomplete_fields = ('owner',)
    inlines = [MasterInline]


class ServiceInline(admin.TabularInline):
    model = Service
    extra = 0


class WorkDayInline(admin.TabularInline):
    model = WorkDay
    extra = 0


class DayOffInline(admin.TabularInline):
    model = DayOff
    extra = 0


class MasterPhotoInline(admin.TabularInline):
    model = MasterPhoto
    extra = 0
    readonly_fields = ('created_at',)


@admin.register(Master)
class MasterAdmin(admin.ModelAdmin):
    list_display = ('name', 'salon', 'city', 'gender', 'active', 'featured', 'removed')
    list_filter = ('gender', 'active', 'featured', 'removed', 'city')
    search_fields = ('name', 'phone', 'city', 'address', 'salon__name')
    list_select_related = ('salon',)
    autocomplete_fields = ('user', 'salon')
    inlines = [ServiceInline, WorkDayInline, DayOffInline, MasterPhotoInline]


@admin.register(Booking)
class BookingAdmin(admin.ModelAdmin):
    list_display = ('date', 'start', 'end', 'master', 'client_label', 'service_name', 'price', 'status', 'paid_amount', 'pay_method')
    list_filter = ('status', 'pay_method')
    search_fields = ('service_name', 'guest_name', 'guest_phone', 'client__name', 'client__phone', 'master__name')
    list_select_related = ('master', 'client')
    autocomplete_fields = ('master', 'client')
    ordering = ('-date', '-start')
    readonly_fields = ('created_at',)

    @admin.display(description='Клиент')
    def client_label(self, b):
        if b.client_id:
            return f'{b.client.name} (+{b.client.phone})'
        return f'{b.guest_name} {("+" + b.guest_phone) if b.guest_phone else ""}'.strip()


@admin.register(Review)
class ReviewAdmin(admin.ModelAdmin):
    list_display = ('master', 'client', 'rating', 'short_text', 'hidden', 'created_at')
    list_filter = ('rating', 'hidden')
    search_fields = ('text', 'master__name', 'client__name')
    list_select_related = ('master', 'client')
    raw_id_fields = ('booking',)
    autocomplete_fields = ('master', 'client')

    @admin.display(description='Текст')
    def short_text(self, r):
        return (r.text[:60] + '…') if len(r.text) > 60 else r.text


@admin.register(Expense)
class ExpenseAdmin(admin.ModelAdmin):
    list_display = ('date', 'owner', 'master', 'category', 'amount', 'note')
    list_filter = ('category',)
    search_fields = ('owner', 'note', 'master__name')
    ordering = ('-date', '-id')


@admin.register(WaitlistEntry)
class WaitlistAdmin(admin.ModelAdmin):
    list_display = ('date', 'master', 'client', 'duration', 'created_at')
    search_fields = ('master__name', 'client__name', 'client__phone')
    list_select_related = ('master', 'client')
    ordering = ('-date',)


@admin.register(ClientNote)
class ClientNoteAdmin(admin.ModelAdmin):
    list_display = ('owner', 'client_key', 'note', 'updated_at')
    search_fields = ('owner', 'client_key', 'note')


@admin.register(Favorite)
class FavoriteAdmin(admin.ModelAdmin):
    list_display = ('user', 'master', 'created_at')
    list_select_related = ('user', 'master')


@admin.register(Setting)
class SettingAdmin(admin.ModelAdmin):
    list_display = ('key', 'value')
