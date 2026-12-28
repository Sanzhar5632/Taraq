from django.core.management.base import BaseCommand

from booking.maintenance import cleanup_sessions


class Command(BaseCommand):
    help = 'Удалить давно забытые входы (сессии)'

    def handle(self, *args, **options):
        self.stdout.write(str(cleanup_sessions()))
