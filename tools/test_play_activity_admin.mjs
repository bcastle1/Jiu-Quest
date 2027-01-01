// Local-only fixture for the Admin panel, its account directory and private reports.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-play-admin', logLevel: 'error',
  esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react'] },
  define: { 'import.meta.env.VITE_PLAYER_ACCOUNTS': '"true"' },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  plugins: [{
    name: 'admin-fixture',
    resolveId: id => id === '/admin-fixture.jsx' ? id : null,
    load: id => id === '/admin-fixture.jsx' ? `
      import { createRoot } from 'react-dom/client';
      import PlayerAdmin from '/src/components/PlayerAdmin.jsx';
      import '/src/styles.css';
      import '/src/premium.css';
      import '/src/game/index.css';
      const root = createRoot(document.getElementById('root'));
      window.mount = token => root.render(<div className="app-shell jq-game">
        <section className="admin-grid"><PlayerAdmin token={token} /></section>
      </div>);
      window.mount('local');
    ` : null,
  }],
});

let browser;
try {
  await server.listen();
  const url = server.resolvedUrls.local[0];
  browser = await chromium.launch({ channel: process.env.JIUQUEST_BROWSER_CHANNEL });
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 850 }, timezoneId: 'UTC' });
    const errors = [];
    const token = (Date.now() + 60000) + '.fixture';
    const at = '2026-12-27T23:57:43Z';
    const player = { id: randomUUID(), username: 'Demo Player', confirmed: true, failedAttempts: 0, createdAt: at };
    const event = { eventId: randomUUID(), userId: player.id, username: player.username, at, registeredAt: at,
      firstTrainingAt: at, country: 'US', region: 'UT', build: 'a'.repeat(40), kind: 'training_complete',
      technique: 'double-leg-takedown', result: 'pass' };
    const guest = { eventId: randomUUID(), guestId: randomUUID(), country: 'US', region: 'VA',
      kind: 'match_complete', result: 'win', at, firstMatchAt: at };
    let internal = false, expire = false, flagsOffline = true, query;
    page.setDefaultTimeout(9000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.accept());
    await page.route('**/*', route => {
      const request = route.request();
      if (!request.url().startsWith(url)) return route.abort();
      if (request.url() === url) return route.fulfill({ contentType: 'text/html', body:
        '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/admin-fixture.jsx"></script>' });
      if (request.url() !== url + 'api/players') return route.continue();
      const signed = request.headers().authorization;
      assert.ok(signed === 'Bearer ' + token || /^Bearer \d{13}\.idle$/.test(signed));
      const { action, ...body } = request.postDataJSON();
      const reply = (json, status = 200) => route.fulfill({ json, status });
      if (expire) return reply({}, 401);
      if (action === 'admin-list') {
        const last = { id: player.id, handle: 'Zebra', email: 'alpha@example.invalid', confirmed: true, failedAttempts: 0 };
        return reply({ players: body.page === 2 ? [last] : [player], limit: 10, total: 26 });
      }
      if (action === 'admin-play-flags') {
        assert.deepEqual(body.ids, [player.id]);
        return flagsOffline ? reply({}, 503) : reply({ flags: [{ id: player.id, internal }] });
      }
      if (action === 'admin-play-classify') {
        assert.equal(body.id, player.id);
        internal = body.internal;
        return reply({ ok: true });
      }
      assert.equal(action, 'admin-play-history');
      query = body;
      const events = [{ ...event, internal }, { ...guest, internal: false }].filter(item =>
        (body.audience === 'all' || item.internal === (body.audience === 'tests')) &&
        (body.identity === 'all' || Boolean(item.userId) === (body.identity === 'account')) &&
        (body.location === 'all' || body.location === (item.region === 'UT' ? 'utah' : 'outside-utah')) &&
        (body.activity === 'all' || body.activity === (item.kind === 'match_complete' ? 'matches' : 'training')) &&
        (!body.userId || body.userId === item.userId));
      const guests = Number(events.some(item => item.guestId));
      const accounts = events.length - guests;
      // Simulate a second page for the initial view.
      const paged = events.length === 2 && body.days === 30;
      return reply({ events: paged && body.page === 2 ? events.slice(1) : events,
        total: paged ? 26 : events.length, summary: { guests, accounts, matches: guests, training: accounts } });
    });

    await page.goto(url);
    await page.waitForSelector('.admin-grid', { state: 'attached' });
    assert.equal(await page.locator('.player-admin').count(), 0);
    await page.evaluate(token => window.mount(token), token);
    const button = name => page.getByRole('button', { name, exact: true });
    const panel = page.getByRole('region', { name: 'Play activity' });
    const noOverflow = async () => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth &&
        [...document.querySelectorAll('.player-admin, .play-events, .player-admin-list')].every(el => el.scrollWidth <= el.clientWidth + 1)));
    };
    await button('View activity').click();
    await panel.getByText('Page 1 of 2').waitFor();
    assert.deepEqual(query, { page: 1, days: 30, identity: 'all', audience: 'players', location: 'all', activity: 'all' });
    await panel.locator('summary').filter({ hasText: 'UT, US' }).click();
    await panel.locator('details[open]').getByText('First training passed').waitFor();
    assert.match(await panel.innerText(), /4:57:43 PM MST/);
    assert.match(await panel.innerText(), /Guest [a-f0-9]{8}/);
    assert.ok(!(await panel.innerText()).includes(guest.guestId));
    await noOverflow();
    if (process.env.JIUQUEST_BROWSER_ARTIFACTS) await panel.screenshot({
      path: process.env.JIUQUEST_BROWSER_ARTIFACTS + '/admin-activity-' + width + '.png' });
    await button('Next events').click();
    await panel.getByText('Page 2 of 2').waitFor();
    const location = panel.getByRole('combobox', { name: 'Estimated location' });
    const activity = panel.getByRole('combobox', { name: 'Activity', exact: true });
    await location.selectOption('outside-utah');
    await panel.getByText('Page 1 of 1').waitFor();
    assert.equal(query.location, 'outside-utah');
    assert.equal(query.page, 1);
    await activity.selectOption('training');
    await panel.getByText('No activity matches these filters.').waitFor();
    await activity.selectOption('matches');
    await panel.locator('summary').filter({ hasText: 'VA, US' }).waitFor();
    assert.equal(query.activity, 'matches');
    await location.selectOption('unknown');
    await panel.getByText('No activity matches these filters.').waitFor();
    assert.equal(query.location, 'unknown');
    await location.selectOption('utah');
    await activity.selectOption('training');
    await panel.locator('summary').filter({ hasText: 'UT, US' }).waitFor();
    assert.equal(query.location, 'utah');
    assert.equal(query.activity, 'training');
    await location.selectOption('all');
    await activity.selectOption('all');
    await panel.getByText('Page 1 of 2').waitFor();
    await panel.getByLabel('Participant').selectOption('guest');
    await panel.getByText('Page 1 of 1').waitFor();
    assert.equal(query.identity, 'guest');
    await panel.getByLabel('Period').selectOption('1');
    await panel.getByLabel('Audience').selectOption('tests');
    await panel.getByText('No activity matches these filters.').waitFor();
    assert.equal(query.days, 1);
    const toggle = panel.getByLabel('Test mode for this tab');
    await toggle.check();
    await button('Hide activity').click();
    await button('View activity').click();
    assert.ok(await toggle.isChecked());
    await toggle.uncheck();
    await page.evaluate(async () => (await import('/src/playActivity.js')).allowActivity(false));
    await panel.getByText(/privacy settings currently prevent/).waitFor();
    await page.evaluate(async () => (await import('/src/playActivity.js')).allowActivity(true));
    await panel.getByText(/privacy settings currently prevent/).waitFor({ state: 'hidden' });

    await button('Manage accounts').click();
    await page.getByText(/Joined Dec 27, 2026, 4:57:43 PM MST/).waitFor();
    await page.getByText(/classifications are unavailable/).waitFor();
    await button('Archive Demo Player').waitFor();
    const list = page.getByRole('list', { name: 'Registered players' });
    assert.equal(await list.locator('strong').textContent(), '1. Demo Player');
    await button('Next').click();
    await list.getByText('alpha@example.invalid').waitFor();
    assert.equal(await list.locator('strong').textContent(), '26. Zebra');
    await noOverflow();
    await button('Previous').click();
    await button('Archive Demo Player').waitFor();
    flagsOffline = false;
    await button('Refresh player accounts').click();
    await button('Mark Demo Player as an internal tester').click();
    await button('Mark Demo Player as a player').waitFor();
    await panel.getByText('1 event · Newest first').waitFor();
    assert.equal(internal, true);
    await button('View activity for Demo Player').click();
    await panel.getByText('Internal test', { exact: true }).waitFor();
    assert.equal(query.userId, player.id);
    assert.equal(query.days, 365);
    await noOverflow();
    if (process.env.JIUQUEST_BROWSER_ARTIFACTS) await page.locator('.admin-grid').screenshot({
      path: process.env.JIUQUEST_BROWSER_ARTIFACTS + '/admin-accounts-' + width + '.png' });
    await button('Mark Demo Player as a player').click();
    await panel.getByText('Player', { exact: true }).waitFor();
    assert.equal(internal, false);
    expire = true;
    await button('Refresh').click();
    await page.getByText(/Your session expired/).waitFor();
    assert.equal(await panel.count(), 0);
    assert.equal(await page.locator('.player-admin-list').count(), 0);
    // A signed session also expires while the report is idle.
    expire = false;
    await page.clock.install({ time: Date.now() });
    await page.evaluate(() => window.mount((Date.now() + 30000) + '.idle'));
    await button('View activity').click();
    await panel.getByText('Page 1 of 2').waitFor();
    await page.clock.fastForward(31000);
    await page.getByText(/Your session expired/).waitFor();
    assert.equal(await panel.count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
    console.log('Play activity Admin passed at ' + width + 'px.');
  }
} finally {
  await browser?.close();
  await server.close();
}
