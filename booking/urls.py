"""Адреса API. Каждый адрес — функция из booking/views/ для нужного метода (GET, POST, PUT, DELETE)."""
from django.urls import path, re_path

from .http import api, api_not_found
from .views import account, client, provider, superadmin

urlpatterns = [
    # ---------- Время, первая настройка, вход ----------
    path('time', api(GET=account.time_now)),
    path('health', api(GET=account.health)),
    path('app-url', api(GET=account.app_url)),
    path('support', api(GET=account.support)),
    path('setup', api(GET=account.setup_get, POST=account.setup_post)),
    path('register', api(POST=account.register)),
    path('auth/config', api(GET=account.auth_config)),
    path('auth/google', api(POST=account.auth_google)),
    path('auth/google/register', api(POST=account.auth_google_register)),
    path('me/google', api(POST=account.me_google_link, DELETE=account.me_google_unlink)),
    path('admin/settings', api(GET=account.admin_settings_get, PUT=account.admin_settings_put)),
    path('login', api(POST=account.login)),
    path('logout', api(POST=account.logout)),
    path('me', api(GET=account.me)),
    path('me/name', api(POST=account.me_name)),
    path('me/password', api(POST=account.me_password)),
    path('me/reapply', api(POST=account.me_reapply)),

    # ---------- Для клиентов ----------
    path('cities', api(GET=client.cities)),
    path('home', api(GET=client.home)),
    path('favorites', api(GET=client.favorites)),
    path('favorites/<str:id>', api(POST=client.favorite_set)),
    path('favorites-merge', api(POST=client.favorites_merge)),
    path('masters', api(GET=client.masters)),
    path('masters/<str:id>', api(GET=client.master_detail)),
    path('masters/<str:id>/slots', api(GET=client.master_slots)),
    path('bookings/<str:id>/move', api(POST=client.booking_move)),
    path('bookings', api(POST=client.booking_create)),
    path('waitlist', api(POST=client.waitlist_add)),
    path('waitlist/<str:id>', api(DELETE=client.waitlist_remove)),
    path('my/waitlist', api(GET=client.my_waitlist)),
    path('my/bookings', api(GET=client.my_bookings)),
    path('bookings/<str:id>/cancel', api(POST=client.booking_cancel)),
    path('bookings/<str:id>/status', api(POST=client.booking_status)),
    path('bookings/<str:id>/review', api(POST=client.booking_review)),

    # ---------- Кабинет мастера / салона ----------
    path('panel', api(GET=provider.panel)),
    path('panel/salon', api(PUT=provider.panel_salon)),
    path('panel/salon/photo', api(POST=provider.panel_salon_photo)),
    path('panel/masters', api(POST=provider.panel_master_add)),
    path('panel/masters/<str:id>/remove', api(POST=provider.panel_master_remove)),
    path('manage/masters/<str:id>', api(GET=provider.manage_get, PUT=provider.manage_put)),
    path('manage/masters/<str:id>/active', api(POST=provider.manage_active)),
    path('manage/masters/<str:id>/photo', api(POST=provider.manage_photo)),
    path('manage/masters/<str:id>/gallery', api(POST=provider.gallery_add)),
    path('manage/masters/<str:id>/gallery/<str:photo_id>', api(DELETE=provider.gallery_remove)),
    path('manage/masters/<str:id>/services', api(PUT=provider.services_put)),
    path('manage/masters/<str:id>/schedule', api(PUT=provider.schedule_put)),
    path('manage/masters/<str:id>/daysoff', api(POST=provider.days_off_add)),
    path('manage/masters/<str:id>/daysoff/<str:date>', api(DELETE=provider.days_off_remove)),
    path('manage/masters/<str:id>/bookings', api(POST=provider.manual_booking)),
    path('manage/masters/<str:id>/slots', api(GET=provider.manage_slots)),

    # ---------- Касса ----------
    path('bookings/<str:id>/pay', api(POST=provider.booking_pay, DELETE=provider.booking_unpay)),
    path('manage/cash', api(GET=provider.cash)),
    path('manage/clients', api(GET=provider.clients)),
    path('bookings/<str:id>/reminded', api(POST=provider.booking_reminded)),
    path('manage/stats', api(GET=provider.stats)),
    path('manage/bookings', api(GET=provider.manage_bookings)),
    path('manage/waitlist', api(GET=provider.manage_waitlist)),
    path('manage/pulse', api(GET=provider.pulse)),
    path('manage/client-note', api(PUT=provider.client_note)),
    path('manage/expenses', api(GET=provider.expenses, POST=provider.expense_add)),
    path('manage/expenses/<str:id>', api(DELETE=provider.expense_remove)),

    # ---------- Суперадмин ----------
    path('admin/stats', api(GET=superadmin.stats)),
    path('admin/providers', api(GET=superadmin.providers)),
    path('admin/masters/<str:id>/featured', api(POST=superadmin.featured)),
    path('admin/activity', api(GET=superadmin.activity)),
    path('admin/day', api(GET=superadmin.day)),
    path('admin/user/<str:id>', api(GET=superadmin.user_card)),
    path('admin/user/<str:id>/note', api(POST=superadmin.user_note)),
    path('admin/users/<str:id>/<str:action>', api(POST=superadmin.user_action)),
    path('admin/invite', api(POST=superadmin.invite)),
    path('admin/clients', api(GET=superadmin.clients)),
    path('admin/bookings', api(GET=superadmin.bookings)),
    path('admin/reviews', api(GET=superadmin.reviews)),
    path('admin/reviews/<str:id>/hidden', api(POST=superadmin.review_hidden)),

    # Неизвестный адрес API.
    re_path(r'^(?P<rest>.*)$', api_not_found),
]
