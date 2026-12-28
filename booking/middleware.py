"""Заголовки безопасности для всех ответов (как раньше в Node-версии)."""
from django.conf import settings

GOOGLE = 'https://accounts.google.com'
CSP = (
    f"default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' {GOOGLE}/gsi/style; "
    f"script-src 'self' {GOOGLE}/gsi/client; frame-src {GOOGLE}/gsi/; connect-src 'self' {GOOGLE}/gsi/; "
    "frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
)


class SecurityHeadersMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        res = self.get_response(request)
        res['X-Content-Type-Options'] = 'nosniff'
        # В интернете по https: браузер всегда открывает сайт только по защищённому адресу.
        if settings.PUBLIC_URL.startswith('https://'):
            res['Strict-Transport-Security'] = 'max-age=31536000'
        res['X-Frame-Options'] = 'DENY'
        # Кнопке Google нужен адрес сайта (без пути) — иначе Google отказывает во входе.
        res['Referrer-Policy'] = 'strict-origin-when-cross-origin'
        # Разрешаем только наш сайт и кнопку «Войти через Google» (accounts.google.com).
        res['Content-Security-Policy'] = CSP
        return res
