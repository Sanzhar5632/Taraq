"""Короткие запросы к базе на SQL (для отчётов и сложных выборок).

Простые изменения сделаны через модели Django (models.py), а большие выборки с JOIN —
обычным SQL: так быстрее и понятнее, что именно считается.
"""
from django.db import connection, transaction


class Result:
    def __init__(self, lastrowid, changes):
        self.lastrowid = lastrowid
        self.changes = changes


def _sql(sql):
    # В SQL пишем «?», а Django ждёт «%s».
    return sql.replace('%', '%%').replace('?', '%s')


def _args(args):
    # NaN (не число) база понимает как «пусто».
    return [None if isinstance(a, float) and a != a else a for a in args]


def one(sql, *args):
    """Одна строка (словарь) или None."""
    with connection.cursor() as c:
        c.execute(_sql(sql), _args(args))
        row = c.fetchone()
        if row is None:
            return None
        return dict(zip([d[0] for d in c.description], row))


def all(sql, *args):  # noqa: A001 — как в SQL
    """Все строки (список словарей)."""
    with connection.cursor() as c:
        c.execute(_sql(sql), _args(args))
        names = [d[0] for d in c.description]
        return [dict(zip(names, r)) for r in c.fetchall()]


def run(sql, *args):
    """Изменение: возвращает номер новой строки и сколько строк изменено."""
    with connection.cursor() as c:
        c.execute(_sql(sql), _args(args))
        return Result(c.lastrowid, c.rowcount)


def tx():
    """Несколько действий как одно целое (всё или ничего)."""
    return transaction.atomic()


def marks(items):
    return ','.join('?' for _ in items)
