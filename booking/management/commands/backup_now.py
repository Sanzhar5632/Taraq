from django.conf import settings
from django.core.management.base import BaseCommand

from booking.backup import backup_now


class Command(BaseCommand):
    help = 'Сделать резервную копию базы за сегодня (если её ещё нет)'

    def add_arguments(self, parser):
        parser.add_argument('--keep', type=int, default=None, help='сколько копий хранить')
        parser.add_argument('--date', default=None, help='дата копии YYYY-MM-DD (по умолчанию сегодня)')

    def handle(self, *args, keep=None, date=None, **options):
        made = backup_now(settings.DB_FILE, settings.UPLOADS_DIR, keep=keep, date=date)
        self.stdout.write(made or '')
