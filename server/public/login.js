// Strona logowania / tworzenia pierwszego konta wersji serwerowej ModelVault.
(function () {
  'use strict';
  const L = {
    pl: { login: 'Zaloguj się', loginLead: 'Podaj login i hasło do tego serwera ModelVault.', setup: 'Pierwsze konto', setupLead: 'Na tym serwerze nie ma jeszcze kont. Utwórz swoje – kolejne osoby dodasz potem w Ustawienia → Konta.', name: 'Imię (wyświetlane)', user: 'Login', pass: 'Hasło', pass2: 'Powtórz hasło', goLogin: 'Zaloguj', goSetup: 'Utwórz konto i wejdź', foot: 'Nie pamiętasz hasła? Poproś inną osobę z kontem o ustawienie nowego.', 'bad-login': 'Nieprawidłowy login lub hasło.', 'too-many': 'Za dużo nieudanych prób. Spróbuj ponownie za kilka minut.', 'bad-username': 'Login może mieć 1–32 znaki: małe litery, cyfry, kropka, myślnik, podkreślenie.', 'weak-password': 'Hasło musi mieć co najmniej 6 znaków.', mismatch: 'Hasła się różnią.', 'already-set-up': 'Konto zostało już utworzone – zaloguj się.', net: 'Brak połączenia z serwerem.' },
    en: { login: 'Sign in', loginLead: 'Enter your username and password for this ModelVault server.', setup: 'First account', setupLead: 'This server has no accounts yet. Create yours – you can add other people later in Settings → Accounts.', name: 'Name (displayed)', user: 'Username', pass: 'Password', pass2: 'Repeat password', goLogin: 'Sign in', goSetup: 'Create account and continue', foot: 'Forgot your password? Ask someone else with an account to set a new one.', 'bad-login': 'Wrong username or password.', 'too-many': 'Too many failed attempts. Try again in a few minutes.', 'bad-username': 'Username: 1–32 characters – lowercase letters, digits, dot, dash, underscore.', 'weak-password': 'The password must have at least 6 characters.', mismatch: 'The passwords do not match.', 'already-set-up': 'The account already exists – sign in.', net: 'Cannot reach the server.' },
    de: { login: 'Anmelden', loginLead: 'Benutzername und Passwort für diesen ModelVault-Server eingeben.', setup: 'Erstes Konto', setupLead: 'Auf diesem Server gibt es noch keine Konten. Lege deins an – weitere Personen fügst du später unter Einstellungen → Konten hinzu.', name: 'Name (angezeigt)', user: 'Benutzername', pass: 'Passwort', pass2: 'Passwort wiederholen', goLogin: 'Anmelden', goSetup: 'Konto anlegen und weiter', foot: 'Passwort vergessen? Bitte eine andere Person mit Konto, ein neues zu setzen.', 'bad-login': 'Falscher Benutzername oder falsches Passwort.', 'too-many': 'Zu viele Fehlversuche. Versuche es in ein paar Minuten erneut.', 'bad-username': 'Benutzername: 1–32 Zeichen – Kleinbuchstaben, Ziffern, Punkt, Bindestrich, Unterstrich.', 'weak-password': 'Das Passwort muss mindestens 6 Zeichen haben.', mismatch: 'Die Passwörter stimmen nicht überein.', 'already-set-up': 'Das Konto existiert bereits – bitte anmelden.', net: 'Server nicht erreichbar.' },
  };
  let lang = 'en';
  try { const v = JSON.parse(localStorage.getItem('mv.lang')); if (L[v]) lang = v; else throw 0; } catch { const n = (navigator.language || 'en').slice(0, 2).toLowerCase(); lang = L[n] ? n : 'en'; }
  const t = (k) => L[lang][k] || L.en[k] || k;
  document.documentElement.lang = lang;
  const setup = location.pathname === '/setup';
  document.body.classList.toggle('setup', setup);
  const $ = (id) => document.getElementById(id);
  document.querySelectorAll('[data-t]').forEach((e) => { e.textContent = t(e.dataset.t); });
  $('title').textContent = setup ? t('setup') : t('login');
  $('lead').textContent = setup ? t('setupLead') : t('loginLead');
  $('go').textContent = setup ? t('goSetup') : t('goLogin');
  $('foot').textContent = setup ? '' : t('foot');
  if (setup) { $('password').autocomplete = 'new-password'; $('password2').required = true; }
  const err = (k) => { $('err').hidden = !k; $('err').textContent = k ? t(k) : ''; };
  $('form').addEventListener('submit', async (e) => {
    e.preventDefault(); err(null);
    if (setup && $('password').value !== $('password2').value) return err('mismatch');
    $('go').disabled = true;
    try {
      const body = { username: $('username').value.trim().toLowerCase(), password: $('password').value };
      if (setup) body.displayName = $('displayName').value.trim();
      const r = await fetch(setup ? '/api/auth/setup' : '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ModelVault': '1' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (j.ok) { location.replace('/'); return; }
      if (j.error === 'already-set-up') { setTimeout(() => location.replace('/login'), 1200); }
      err(j.error || 'bad-login');
    } catch { err('net'); }
    $('go').disabled = false;
  });
  $(setup ? 'displayName' : 'username').focus();
})();
