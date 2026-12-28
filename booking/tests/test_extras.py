"""Перенос записи клиентом, салоны без мастеров, подсказки админу, заметки о клиентах, расходы,
сигнал о новых записях и подготовка к интернету. На демо-данных."""
import re
import time
from urllib.parse import quote

from booking import conf, db
from booking.maintenance import cleanup_sessions
from booking.util import add_days

from .test_admin import DemoTestCase


class MoveAndSalonTests(DemoTestCase):
    def setUp(self):
        super().setUp()
        self.admin = self.login('77000000000', 'admin123')

    def free_slots(self, mid, q, tok):
        """Ближайшие свободные времена у мастера (несколько дней, не больше трёх с одного дня)."""
        out = []
        today = self.get('/api/time').data['date']
        for i in range(1, 10):
            if len(out) >= 12:
                break
            date = add_days(today, i)
            r = self.get(f'/api/masters/{mid}/slots?date={date}&{q}', tok).data
            for s in [x for x in (r.get('slots') or []) if x['free']][:3]:
                out.append({'date': date, 'time': s['time']})
        return out

    def master_by_name(self, name):
        return next(m for m in self.get('/api/masters').data['masters'] if m['name'] == name)

    def test_move_booking(self):
        """Перенос: свободное время, пересечение с собой, лимит, мастер видит перенос."""
        client = self.login('77012222222')
        timur = self.master_by_name('Тимур')
        detail = self.get(f"/api/masters/{timur['id']}").data
        svc = next(s for s in detail['services'] if s['duration'] >= 30)
        slots = self.free_slots(timur['id'], f"service={svc['id']}", client)
        first = slots[0]
        booked = self.post('/api/bookings', {'masterId': timur['id'], 'serviceId': svc['id'], **first}, client)
        self.assertEqual(booked.status, 200, booked.data)
        b = booked.data['booking']
        self.assertIs(b['can_move'], True)
        self.assertEqual(b['moves_left'], 2)

        # Своё время не мешает — можно сдвинуть на 15 минут.
        move_slots = self.get(f"/api/masters/{timur['id']}/slots?date={first['date']}&move={b['id']}", client).data['slots']
        plus15 = next(s for s in move_slots if s['time'] > first['time'] and s['free'])
        normal = self.get(f"/api/masters/{timur['id']}/slots?date={first['date']}&service={svc['id']}", client).data['slots']
        self.assertIs(next(s for s in normal if s['time'] == first['time'])['free'], False)

        same = self.post(f"/api/bookings/{b['id']}/move", first, client)
        self.assertEqual((same.status, same.data['error']), (400, 'same_time'))

        # Чужой клиент не может ни переносить, ни смотреть слоты переноса.
        other = self.login('77013333333')
        self.assertEqual(self.post(f"/api/bookings/{b['id']}/move", {'date': first['date'], 'time': plus15['time']}, other).status, 404)
        self.assertEqual(self.get(f"/api/masters/{timur['id']}/slots?date={first['date']}&move={b['id']}", other).status, 404)

        m1 = self.post(f"/api/bookings/{b['id']}/move", {'date': first['date'], 'time': plus15['time']}, client)
        self.assertEqual(m1.status, 200, m1.data)
        self.assertEqual(m1.data['booking']['start'], plus15['time'])
        self.assertEqual(m1.data['booking']['moved_from'], f"{first['date']} {first['time']}")
        self.assertEqual(m1.data['booking']['moves_left'], 1)

        # Время, занятое другой записью, — нельзя.
        later = [s for s in self.get(f"/api/masters/{timur['id']}/slots?date={first['date']}&move={b['id']}", client).data['slots']
                 if s['free'] and s['time'] > plus15['time']]
        target = later[-1]
        self.assertEqual(self.post('/api/bookings', {'masterId': timur['id'], 'serviceId': svc['id'], 'date': first['date'], 'time': target['time']}, other).status, 200)
        taken = self.post(f"/api/bookings/{b['id']}/move", {'date': first['date'], 'time': target['time']}, client)
        self.assertEqual((taken.status, taken.data['error']), (409, 'slot_taken'))

        # Перенос 2 на другой день, затем лимит.
        another = next(s for s in slots if s['date'] != first['date'])
        m2 = self.post(f"/api/bookings/{b['id']}/move", another, client)
        self.assertEqual(m2.status, 200, m2.data)
        self.assertIs(m2.data['booking']['can_move'], False)
        m3 = self.post(f"/api/bookings/{b['id']}/move", next(s for s in slots if s['date'] != another['date']), client)
        self.assertEqual((m3.status, m3.data['error']), (400, 'move_limit'))

        # Мастер видит перенос, напоминание сброшено.
        timur_tok = self.login('77051234567')
        seen = next(x for x in self.get(f"/api/manage/bookings?master={timur['id']}&scope=upcoming", timur_tok).data['bookings'] if x['id'] == b['id'])
        self.assertEqual(seen['date'], another['date'])
        self.assertEqual(seen['moved_from'], f"{first['date']} {plus15['time']}")
        self.assertIs(seen['reminded'], False)

        # Отменённую запись перенести нельзя.
        b2 = self.post('/api/bookings', {'masterId': timur['id'], 'serviceId': svc['id'], **slots[-1]}, client).data['booking']
        self.post(f"/api/bookings/{b2['id']}/cancel", {}, client)
        self.assertEqual(self.post(f"/api/bookings/{b2['id']}/move", slots[3], client).data['error'], 'cannot_move')

    def test_move_hidden_master(self):
        """Мастер скрыл профиль — перенести нельзя, понятная причина."""
        client = self.login('77011111111')
        aziza = self.master_by_name('Азиза')
        svc = self.get(f"/api/masters/{aziza['id']}").data['services'][0]
        slots = self.free_slots(aziza['id'], f"service={svc['id']}", client)
        b = self.post('/api/bookings', {'masterId': aziza['id'], 'serviceId': svc['id'], **slots[0]}, client).data['booking']
        aziza_tok = self.login('77079876543')
        self.post(f"/api/manage/masters/{aziza['id']}/active", {'active': False}, aziza_tok)
        mine = next(x for x in self.get('/api/my/bookings', client).data['bookings'] if x['id'] == b['id'])
        self.assertIs(mine['can_move'], False)
        self.assertEqual(self.post(f"/api/bookings/{b['id']}/move", slots[1], client).data['error'], 'master_unavailable')

    def providers(self, q):
        return self.get('/api/admin/providers?q=' + quote(q), self.admin).data

    def test_salon_without_masters(self):
        """Салон без мастеров виден клиентам с телефоном и пропадает из этого списка, когда появится мастер."""
        reg = self.post('/api/register', {'role': 'salon', 'name': 'Тест Салон', 'phone': '77070001122', 'password': '123456'})
        self.assertEqual(reg.status, 200, reg.data)
        salon_tok = reg.data['token']
        pending = self.providers('тест салон')[0]
        self.assertEqual(pending['missing'], ['salon_profile', 'no_masters'])
        self.post(f"/api/admin/users/{pending['id']}/approve", {}, self.admin)
        self.assertFalse(any(s['name'] == 'Тест Салон' for s in self.get('/api/masters').data['salons']))

        panel = self.get(f"/api/panel?salon={pending['id']}", self.admin).data
        self.assertIs(panel['by_admin'], True)
        self.assertIs(panel['salon_complete'], False)
        saved = self.put(f"/api/panel/salon?salon={pending['id']}",
                         {'name': 'Тест Салон', 'phone': '+7 707 000 11 22', 'city': 'Шымкент', 'address': 'ул. Абая, 1'}, self.admin)
        self.assertEqual(saved.status, 200, saved.data)
        self.assertEqual(saved.data['city'], 'Шымкент')

        card = next(s for s in self.get('/api/masters').data['salons'] if s['name'] == 'Тест Салон')
        self.assertEqual(card['phone'], '77070001122')
        self.assertTrue(any(s['id'] == card['id'] for s in self.get('/api/masters?q=' + quote('абая')).data['salons']))
        self.assertFalse(any(s['id'] == card['id'] for s in self.get('/api/masters?city=' + quote('Сайрам')).data['salons']))
        only = self.get(f"/api/masters?salon={card['id']}").data
        self.assertEqual(only['salon']['name'], 'Тест Салон')
        self.assertEqual(len(only['masters']), 0)
        self.assertEqual([s['id'] for s in only['salons']], [card['id']])
        self.assertEqual(self.providers('тест салон')[0]['missing'], ['no_masters'])

        mid = self.post('/api/panel/masters', {'name': 'Новый мастер'}, salon_tok).data['id']
        self.assertEqual(self.providers('тест салон')[0]['missing'], ['masters_incomplete'])
        self.put(f'/api/manage/masters/{mid}/services', {'services': [{'name': 'Стрижка', 'price': 3000, 'duration': 30}]}, salon_tok)
        self.put(f'/api/manage/masters/{mid}/schedule',
                 {'days': [{'weekday': w, 'start': '09:00', 'end': '18:00'} for w in range(7)]}, salon_tok)
        after = self.get(f"/api/masters?salon={card['id']}").data
        self.assertEqual(len(after['masters']), 1)
        self.assertEqual(len(after['salons']), 0)
        self.assertEqual(self.providers('тест салон')[0]['missing'], [])

    def test_salon_panel_only_admin(self):
        """Кабинет салона через ?salon= доступен только админу."""
        own = self.get('/api/panel?salon=1', self.login('77021112233')).data
        self.assertNotIn('by_admin', own)
        client = self.login('77012222222')
        self.assertEqual(self.get('/api/panel?salon=1', client).status, 403)
        self.assertEqual(self.put('/api/panel/salon?salon=1', {'name': 'X'}, client).status, 403)

    def test_missing_hints(self):
        """Подсказка админу, чего не хватает мастеру."""
        self.assertEqual(self.providers('ербол')[0]['missing'], ['profile', 'services', 'schedule'])
        self.assertEqual(self.providers('тимур')[0]['missing'], [])

    def test_app_url(self):
        r = self.get('/api/app-url').data
        self.assertIsInstance(r['url'], str)
        self.assertIs(r['public'], False)


class NotesExpensesPulseTests(DemoTestCase):
    def setUp(self):
        super().setUp()
        self.timur = self.login('77051234567')
        self.aziza = self.login('77079876543')
        self.salon = self.login('77021112233')
        self.client_tok = self.login('77011111111')
        self.admin = self.login('77000000000', 'admin123')
        self.mid = self.get('/api/panel', self.timur).data['master']['id']
        self.aziza_mid = self.get('/api/panel', self.aziza).data['master']['id']
        d = self.get(f'/api/manage/masters/{self.mid}', self.timur).data
        self.services = d['services']
        self.today = d['today']

    def manual(self, mid, tok, time_, name, phone='', service=None):
        return self.post(f'/api/manage/masters/{mid}/bookings', {
            'serviceIds': [service or self.services[0]['id']], 'date': self.today, 'time': time_, 'anyTime': True,
            'clientName': name, 'clientPhone': phone,
        }, tok)

    def clients(self, mid, tok, q=''):
        return self.get(f'/api/manage/clients?master={mid}' + (f'&q={quote(q)}' if q else ''), tok).data['clients']

    def test_client_note(self):
        """Заметка о клиенте: в списке клиентов и в записях, чужой мастер её не видит."""
        r = self.manual(self.mid, self.timur, '00:10', 'Заметкин', '+7 701 555 44 33')
        self.assertEqual(r.status, 200, r.data)
        c = next(x for x in self.clients(self.mid, self.timur) if x['phone'] == '77015554433')
        self.assertEqual(c['note'], '')
        text = 'Насадка 2, аллергия на краску'
        saved = self.put('/api/manage/client-note', {'master': self.mid, 'key': c['key'], 'note': '  ' + text + ' '}, self.timur)
        self.assertEqual((saved.status, saved.data['note']), (200, text))
        self.assertEqual(next(x for x in self.clients(self.mid, self.timur) if x['key'] == c['key'])['note'], text)
        self.assertTrue(any(x['key'] == c['key'] for x in self.clients(self.mid, self.timur, 'аллергия')))
        day = self.get(f'/api/manage/bookings?master={self.mid}&scope=day&date={self.today}', self.timur).data['bookings']
        self.assertEqual(next(b for b in day if b['id'] == r.data['id'])['client_note'], text)

        self.assertEqual(self.put('/api/manage/client-note', {'master': self.mid, 'key': c['key'], 'note': 'чужое'}, self.aziza).status, 404)
        self.assertFalse(any(x['note'] == text for x in self.clients(self.aziza_mid, self.aziza)))
        self.assertEqual(self.put('/api/manage/client-note', {'master': self.mid, 'key': c['key'], 'note': 'x'}, self.client_tok).status, 403)
        # Пустой текст — заметка удаляется.
        self.put('/api/manage/client-note', {'master': 'all', 'key': c['key'], 'note': ''}, self.timur)
        self.assertEqual(next(x for x in self.clients(self.mid, self.timur) if x['key'] == c['key'])['note'], '')
        self.assertEqual(self.put('/api/manage/client-note', {'master': self.mid, 'key': 'x', 'note': 'a'}, self.timur).data['error'], 'bad_client')

    def test_salon_note_shared(self):
        """Заметка салона общая для всех его мастеров."""
        m1 = self.get('/api/panel', self.salon).data['masters'][0]['id']
        svc = self.get(f'/api/manage/masters/{m1}', self.salon).data['services'][0]
        r = self.manual(m1, self.salon, '00:20', 'Салонный клиент', service=svc['id'])
        self.assertEqual(r.status, 200, r.data)
        key = 'nсалонный клиент'
        self.assertEqual(self.put('/api/manage/client-note', {'master': 'all', 'key': key, 'note': 'Любит короче'}, self.salon).status, 200)
        self.assertEqual(next(x for x in self.clients(m1, self.salon) if x['key'] == key)['note'], 'Любит короче')
        self.assertEqual(self.put('/api/manage/client-note', {'master': 'all', 'key': key, 'note': 'x'}, self.admin).data['error'], 'pick_master')

    def cash(self, master, period, tok):
        return self.get(f'/api/manage/cash?master={master}&period={period}', tok).data

    def test_expenses(self):
        """Расходы: добавить, отчёт показывает прибыль, удалить, чужие не видны."""
        b = self.manual(self.mid, self.timur, '03:00', 'Платящий')
        self.assertEqual(self.post(f"/api/bookings/{b.data['id']}/pay", {'amount': 3000, 'method': 'cash'}, self.timur).status, 200)
        before = self.cash(self.mid, self.today, self.timur)
        self.assertEqual(before['expenses_total'], 0)
        self.assertEqual(before['profit'], before['total'])

        e1 = self.post('/api/manage/expenses', {'master': self.mid, 'amount': 1200, 'category': 'materials', 'note': 'бритвы'}, self.timur)
        self.assertEqual(e1.status, 200, e1.data)
        e2 = self.post('/api/manage/expenses', {'master': 'all', 'amount': 500, 'category': 'other', 'date': self.today}, self.timur)
        self.assertEqual(e2.status, 200, e2.data)
        rep = self.cash(self.mid, self.today, self.timur)
        self.assertEqual(rep['expenses_total'], 1700)
        self.assertEqual(rep['expenses']['materials'], 1200)
        self.assertEqual(rep['profit'], rep['total'] - 1700)
        lst = self.get('/api/manage/expenses?master=all&period=week', self.timur).data
        self.assertEqual(lst['total'], 1700)
        self.assertEqual(len(lst['items']), 2)

        def err(body, tok=self.timur):
            return self.post('/api/manage/expenses', body, tok).data['error']

        self.assertEqual(err({'master': self.mid, 'amount': 0, 'category': 'rent'}), 'bad_amount')
        self.assertEqual(err({'master': self.mid, 'amount': 10, 'category': 'cars'}), 'bad_category')
        self.assertEqual(err({'master': self.mid, 'amount': 10, 'category': 'rent', 'date': add_days(self.today, 40)}), 'bad_date')
        self.assertEqual(self.get(f'/api/manage/expenses?master={self.mid}&period=week', self.aziza).status, 404)
        self.assertEqual(self.get('/api/manage/expenses?master=all&period=week', self.aziza).data['total'], 0)
        self.assertEqual(self.delete(f"/api/manage/expenses/{e1.data['id']}", self.aziza).status, 404)
        self.assertEqual(self.post('/api/manage/expenses', {'master': self.mid, 'amount': 10, 'category': 'rent'}, self.client_tok).status, 403)

        self.assertEqual(self.delete(f"/api/manage/expenses/{e1.data['id']}", self.timur).status, 200)
        self.assertEqual(self.cash(self.mid, self.today, self.timur)['expenses_total'], 500)

    def test_salon_expenses(self):
        """Расходы салона: общие и по мастеру."""
        ids = [m['id'] for m in self.get('/api/panel', self.salon).data['masters']]
        self.post('/api/manage/expenses', {'master': 'all', 'amount': 50000, 'category': 'rent'}, self.salon)
        self.post('/api/manage/expenses', {'master': ids[0], 'amount': 2000, 'category': 'materials'}, self.salon)
        self.assertEqual(self.cash('all', 'month', self.salon)['expenses_total'], 52000)
        self.assertEqual(self.cash(ids[0], 'month', self.salon)['expenses_total'], 2000)
        if len(ids) > 1:
            self.assertEqual(self.cash(ids[1], 'month', self.salon)['expenses_total'], 0)
        self.assertNotIn('rent', self.cash('all', 'month', self.timur)['expenses'])

    def test_pulse(self):
        """Сигнал: новая запись, перенос и отмена клиентом видны мастеру, свои записи из кассы — нет."""
        first = self.get('/api/manage/pulse', self.timur).data
        self.assertEqual(first['events'], [])
        self.assertRegex(first['now'], r'^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$')
        time.sleep(1.1)  # время в базе с точностью до секунды
        since = quote(first['now'])

        def events(tok=self.timur):
            return self.get('/api/manage/pulse?since=' + since, tok).data['events']

        self.manual(self.mid, self.timur, '01:30', 'Сам')
        self.assertEqual(len(events()), 0)

        sid = self.services[0]['id']
        for i in range(2, 12):
            date = add_days(self.today, i)
            slots = [s for s in (self.get(f'/api/masters/{self.mid}/slots?date={date}&service={sid}', self.client_tok).data.get('slots') or []) if s['free']]
            if len(slots) >= 2:
                break
        bk = self.post('/api/bookings', {'masterId': self.mid, 'serviceId': sid, 'date': date, 'time': slots[0]['time']}, self.client_tok)
        self.assertEqual(bk.status, 200, bk.data)
        bid = bk.data['booking']['id']
        ev = events()
        self.assertEqual([(e['type'], e['booking_id']) for e in ev], [('new', bid)])
        self.assertEqual(len(events(self.aziza)), 0)

        self.assertEqual(self.post(f'/api/bookings/{bid}/move', {'date': date, 'time': slots[1]['time']}, self.client_tok).status, 200)
        self.assertEqual(self.post(f'/api/bookings/{bid}/cancel', {}, self.client_tok).status, 200)
        self.assertEqual(sorted(e['type'] for e in events()), ['cancelled', 'moved', 'new'])
        self.assertEqual(self.get('/api/manage/pulse', self.client_tok).status, 403)

    def test_internet_ready(self):
        """Проверка «жив ли сайт», вход устаревает, лимит регистраций."""
        h = self.get('/api/health')
        self.assertEqual(h.status, 200)
        self.assertIs(h.data['ok'], True)

        tok = self.login('77012222222')
        db.run("UPDATE sessions SET last_used = datetime('now', ?) WHERE token = ?", f'-{conf.SESSION_DAYS + 1} days', tok)
        self.assertEqual(self.get('/api/me', tok).status, 401)
        fresh = self.login('77012222222')
        db.run("INSERT INTO sessions(token, user_id, created_at) VALUES('old1', 1, datetime('now', '-400 days'))")
        self.assertGreaterEqual(cleanup_sessions(), 1)
        self.assertEqual(self.get('/api/me', fresh).status, 200)

        last = None
        for i in range(21):
            last = self.post('/api/register', {'role': 'client', 'name': f'Бот {i}', 'phone': f'+7 702 000 00 {i:02d}', 'password': '123456'})
        self.assertEqual((last.status, last.data['error']), (429, 'too_many_attempts'))
