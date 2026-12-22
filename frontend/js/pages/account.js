import { api, get, post, prefs, savePrefs, setMe, signIn, signOut, state } from '../api.js';
import { action, avatar, checkbox, field, form, h, modal, recoveryDialog, toast } from '../ui.js';

const go = (path) => { location.hash = path; };
const nick = (value = '') => field('Nickname', { name: 'nickname', value, required: true, minlength: '3', maxlength: '16', pattern: '[A-Za-z0-9_\\-]+', autocomplete: 'username', spellcheck: 'false' }, '3 to 16 letters, numbers, hyphens or underscores.');
const password = (label, name, autocomplete) => field(label, { name, type: 'password', required: true, minlength: '10', maxlength: '128', autocomplete }, autocomplete === 'new-password' ? 'At least 10 characters. Do not reuse your Steam password.' : null);
const after = (next) => { if (next && next !== location.hash.slice(1)) go(next); else if (next) window.dispatchEvent(new HashChangeEvent('hashchange')); else go('/matchmaking'); };

export const login = ({ next } = {}) => ({ node: h('div', { class: 'narrow' }, h('h1', {}, 'Sign in'),
  form([nick(), password('Password', 'password', 'current-password')], 'Sign in', async (data) => { await signIn('/api/auth/login', data); after(next); }),
  h('p', { class: 'muted' }, 'No account yet? ', h('a', { href: '#/register' }, 'Create account'), '. Lost your password? ', h('a', { href: '#/recover' }, 'Recover with your code'), '.')) });

export const register = () => ({ node: h('div', { class: 'narrow' }, h('h1', {}, 'Create account'), h('p', { class: 'muted' }, 'We only ask for a nickname and a password. Pick a nickname that does not reveal your real name.'),
  form([nick(), password('Password', 'password', 'new-password')], 'Create account', async (data) => {
    const { recoveryCode } = await signIn('/api/auth/register', data);
    recoveryDialog(recoveryCode, () => go('/matchmaking'));
  }), h('p', { class: 'muted' }, 'Already have an account? ', h('a', { href: '#/login' }, 'Sign in'), '.')) });

export const recover = () => ({ node: h('div', { class: 'narrow' }, h('h1', {}, 'Recover account'),
  form([nick(), field('Recovery code', { name: 'recovery_code', required: true, autocomplete: 'off', placeholder: 'XXXXX-XXXXX-XXXXX-XXXXX' }), password('New password', 'password', 'new-password')], 'Reset password', async (data) => {
    const { recoveryCode } = await signIn('/api/auth/recover', data);
    recoveryDialog(recoveryCode, () => go('/'));
  }), h('p', { class: 'muted' }, 'Lost the code too? Contact a community administrator.')) });

export const link = ({ query }) => {
  const code = query.get('code') ?? '';
  const box = h('div', { class: 'narrow' }, h('h1', {}, 'Connect the launcher'), h('p', { class: 'muted' }, 'Only confirm if you just started signing in from your Reborn Client and the code below matches the one it shows.'),
    form([field('Code', { name: 'code', value: code, required: true, placeholder: 'XXXX-XXXX', autocomplete: 'off' })], `Connect as ${state.me.nickname}`, async (data) => {
      await post('/api/launcher/link', data);
      box.replaceChildren(h('h1', {}, 'Launcher connected'), h('p', { class: 'muted' }, 'You can return to Reborn Client. Sign-in finishes in a few seconds.'));
    }));
  return { node: box };
};

export const settings = () => {
  const setting = (title, text, content) => h('section', { class: 'setting' }, h('div', {}, h('h3', {}, title), h('p', { class: 'muted small' }, text)), h('div', {}, content));
  const avatars = h('div', { class: 'avatars' });
  const drawAvatars = () => avatars.replaceChildren(...state.meta.avatars.map((id) => {
    const btn = action(avatar(id), async () => { setMe(await api('PATCH', '/api/me', { avatar: id })); drawAvatars(); }, { class: '', 'aria-label': `Avatar ${id}` });
    btn.setAttribute('aria-pressed', String(state.me.avatar === id));
    return btn;
  }));
  drawAvatars();
  return { node: h('div', {}, h('h1', {}, 'Settings'), h('br'),
    setting('Avatar', 'Choose an emblem. Image uploads are not accepted because they can contain location data.', avatars),
    setting('Nickname', 'Up to two changes per day. Your history follows the change.', form([nick(state.me.nickname)], 'Save nickname', async (data) => { setMe(await api('PATCH', '/api/me', data)); toast('Nickname updated.'); })),
    setting('Privacy', 'Your Elo and ranking position are always public.', checkbox('publicHistory', 'Show my match history on my profile', state.me.publicHistory, async (e) => {
      try { setMe(await api('PATCH', '/api/me', { publicHistory: e.target.checked })); toast('Preference saved.'); } catch (error) { e.target.checked = !e.target.checked; toast(error.message, true); }
    })),
    setting('Alerts', 'Stored in this browser only.', h('div', { class: 'form' }, checkbox('sound', 'Play a sound when a match is found', prefs.sound, (e) => savePrefs({ sound: e.target.checked })),
      checkbox('notifications', 'System notification when the tab is in the background', prefs.notifications, async (e) => {
        const allowed = !e.target.checked || (typeof Notification !== 'undefined' && await Notification.requestPermission() === 'granted');
        if (!allowed) { e.target.checked = false; toast('The browser blocked notifications.', true); }
        savePrefs({ notifications: e.target.checked });
      }), checkbox('motion', 'Interface animations', prefs.motion, (e) => savePrefs({ motion: e.target.checked })))),
    setting('Password', 'Changing your password ends your other sessions.', form([password('Current password', 'current', 'current-password'), password('New password', 'password', 'new-password')], 'Change password', async (data, target) => { await signIn('/api/me/password', data); target.reset(); toast('Password changed.'); })),
    setting('Recovery code', 'Generating a new code invalidates the previous one.', form([password('Confirm your password', 'password', 'current-password')], 'Generate new code', async (data, target) => { const { recoveryCode } = await post('/api/me/recovery', data); target.reset(); recoveryDialog(recoveryCode); })),
    setting('Sessions', 'Ends access in every browser and in the launcher.', action('Sign out of all devices', async () => { await signOut('/api/me/sessions/clear'); go('/'); })),
    setting('Delete account', "Erases your nickname, avatar and credentials. Matches stay in other players' history without identifying you.", action('Delete my account', () => modal('Delete account', (close) => form([h('p', {}, 'This cannot be undone.'), password('Confirm your password', 'password', 'current-password')], 'Delete permanently', async (data) => { await signOut('/api/me/delete', data); close(); go('/'); toast('Account deleted.'); }, h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel'))), { class: 'btn danger' }))) };
};

export const privacy = async () => {
  await get('/api/health').catch(() => null);
  const block = (title, ...text) => h('section', { class: 'stack tight' }, h('h2', {}, title), text.map((t) => h('p', {}, t)));
  return { node: h('div', { class: 'stack' }, h('h1', {}, 'Privacy'),
    block('What we store', 'Nickname, avatar, Elo, matches, reports, disputes and penalties. Passwords, codes and sessions are stored only as hashes.'),
    block('What we do not store', 'We do not ask for a name, email, phone number, CPF or Steam account. We use no analytics, ads or trackers. Your IP address is held in memory to limit attempts and is never written to the database.'),
    block('Who else receives data', "The site is hosted on GitHub Pages and the API connection may go through Cloudflare. Those companies process visitors' IP addresses under their own policies.", 'When you join a match, the game server sees your IP, as on any Counter-Strike server.'),
    block("Using the platform in the launcher's Server field", 'Reborn Client sends hardware identifiers and Steam tickets to the address set in Server. This platform discards that data without reading it. To play on the official service, restore the original address.'),
    block('Your controls', 'You can hide your history, end sessions and delete your account in Settings.')) };
};