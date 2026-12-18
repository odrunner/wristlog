-- Wear test launch announcement (push and bell), sent 2026-12-17 on the owner's yes.
-- Inserted here with its translations because the Admin form needs the owner's sign-in.
-- pg_cron deliver-announcements picks it up within 5 minutes, 400 members per run.
INSERT INTO announcements (body, translations, action, segment, send_at)
SELECT 'New: the wear test. Two photos a day apart show what your watch gains or loses in real use.',
  jsonb_build_object(
    'es', 'Nuevo: la prueba de uso. Dos fotos con un día de diferencia muestran lo que tu reloj adelanta o atrasa en el uso real.',
    'it', 'Novità: il test al polso. Due foto a un giorno di distanza mostrano quanto il tuo orologio anticipa o ritarda nell''uso reale.',
    'fr', 'Nouveau : le test au porter. Deux photos à un jour d''intervalle montrent ce que votre montre avance ou retarde en usage réel.',
    'tr', 'Yeni: kullanım testi. Bir gün arayla çekilen iki fotoğraf, saatinin gerçek kullanımda ne kadar ileri gittiğini veya geri kaldığını gösterir.',
    'de', 'Neu: der Tragetest. Zwei Fotos im Abstand von einem Tag zeigen, wie viel deine Uhr im echten Gebrauch vor- oder nachgeht.',
    'pt', 'Novo: o teste de uso. Duas fotos com um dia de intervalo mostram o que o teu relógio adianta ou atrasa no uso real.'),
  'open_wear_test', 'has_watch', now()
WHERE NOT EXISTS (SELECT 1 FROM announcements WHERE action = 'open_wear_test' AND segment = 'has_watch');
