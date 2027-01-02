// Package the settings and account APIs without any game assets or secrets.
import { readFileSync } from 'node:fs';
import { allMoves, BELTS, positionLabels, promotionPaths } from '../src/data/curriculum.js';
import { moveSurfaces } from '../src/moveAvailability.js';

const catalog = Object.fromEntries(allMoves.map(move => [move.id, moveSurfaces]));
const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const files = ['package.json', 'api/move-availability.js', 'api/players.js', 'players.js', 'playerMail.js',
  'handler.js', 'leaderboard.js', 'settingsStore.js', 'playActivity.js', 'tournament.js',
  'api/settings-events.js', 'settingsEvents.js', 'settingsBroadcast.js'].map(file => ({
  file, data: source('settings-service/' + file).replaceAll('../src/', './'),
}));
for (const file of ['arenaModes.js', 'platformSettings.js', 'beltProgress.js', 'starterCredits.js', 'leaderboardWeights.js', 'athleteAppearance.js', 'playerUsername.js',
  'accountFighter.js', 'nameModeration.js', 'playerPassword.js', 'customizationOptions.js', 'rivals.js', 'rivalDifficulty.js',
  'moveAvailability.js', 'arena/unlocks.js', 'arena/exchange.js', 'arena/positionActions.js', 'arena/continuity.js',
  'arena/bonuses.js', 'arena/outcome.js', 'arena/attempts.js', 'arena/matchText.js', 'data/rotoEdge.js',
  'unreal/techniqueIds.js', 'unity/bridge.js', 'unreal/techniqueStudies.json', 'unreal/mountedStudy.json',
  'unreal/athlete.js', 'unreal/athleteHeadOptions.js', 'unreal/athleteBody.js', 'unreal/athleteSkin.js', 'unreal/facialHair.js',
  'unreal/athletePresetFronts.json', 'unreal/athletePresetStanding.json', 'unreal/feminineBodyFaces.json',
  'unreal/animationSkinColors.json', 'unreal/shavedCrown.js', 'unreal/athleteScalps.json']) {
  files.push({ file, data: source('src/' + file) });
}
const techniques = allMoves.map(({ id, belt, preview, name, category, type, starts, good, poor, endsIn,
  weight, isSubmission, steps, scenario, phase }) => ({ id, belt, preview, name, category, type, starts,
  good, poor, endsIn, weight, isSubmission, steps, scenario, phase }));
files.push({ file: 'data/curriculum.js', data: Object.entries({ allMoves: techniques, BELTS, positionLabels, promotionPaths })
  .map(([name, value]) => 'export const ' + name + ' = ' + JSON.stringify(value) + ';\n').join('') });
files.push({ file: 'catalog.js', data: 'export default ' + JSON.stringify(catalog) + ';\n' });
// Explicit one-time release job. Regular deployments don't run migrations or
// need a database driver. The build fails closed before the API is published.
const rebuild = process.argv.includes('--rebuild-standings');
const standings = rebuild || ['--player-lifecycle', '--leaderboard', '--check-leaderboard'].some(flag => process.argv.includes(flag));
const queryOnly = !standings && (process.argv.includes('--standings-query') || process.argv.includes('--tournament'));
const usernameSchema = (standings && !rebuild) || process.argv.includes('--username-spaces');
const claimUsername = usernameSchema || process.argv.includes('--claim-username');
const playActivity = process.argv.includes('--play-activity');
const directory = process.argv.includes('--player-directory');
const presence = process.argv.includes('--presence');
const exitWins = process.argv.includes('--tournament-exit-wins');
const recordLosses = process.argv.includes('--tournament-record-losses');
const lobbyRecords = process.argv.includes('--tournament-lobby-records');
const config = { functions: { 'api/settings-events.js': { maxDuration: 300, supportsCancellation: true } } };
if (standings || claimUsername || queryOnly || exitWins || recordLosses || lobbyRecords ||
    process.argv.includes('--username-default') || playActivity || directory || presence) {
  const pkg = JSON.parse(files[0].data);
  pkg.devDependencies = { postgres: '3.4.8' };
  files[0].data = JSON.stringify(pkg);
  if (presence || standings) {
    files.push({ file: 'presence.sql', data: [
      source('supabase/migrations/202701020001_presence.sql'),
      source('supabase/migrations/202701020003_open_tab_presence.sql'),
    ].join('\n') });
  }
  if (directory || process.argv.includes('--player-lifecycle')) {
    files.push({ file: 'player-directory.sql', data: source('supabase/migrations/202701010001_player_directory.sql') });
  }
  if (playActivity) {
    files.push({ file: 'play-activity.sql', data: source('supabase/migrations/202612290002_play_activity.sql') });
  }
  if (process.argv.includes('--player-lifecycle')) {
    files.push({ file: 'lifecycle.sql', data: source('supabase/migrations/202612240002_player_lifecycle.sql') });
  }
  if (standings) {
    files.push({ file: 'leaderboard.sql', data: source('supabase/migrations/202612270001_leaderboard.sql') });
    files.push({ file: 'account.sql', data: source('supabase/migrations/202612270002_account_settings.sql') });
    files.push({ file: 'portraits.sql', data: source('supabase/migrations/202612270003_leaderboard_portraits.sql') });
  }
  if (standings || queryOnly) {
    files.push({ file: 'tournament.sql', data: [
      source('supabase/migrations/202701020004_tournament.sql'),
      source('supabase/migrations/202701020006_tournament_penalties.sql'),
      source('supabase/migrations/202701020008_tournament_exit_wins.sql'),
    ].join('\n') });
  } else if (exitWins) {
    files.push({ file: 'tournament.sql', data: source('supabase/migrations/202701020008_tournament_exit_wins.sql') });
  }
  if (standings || queryOnly || recordLosses) {
    files.push({ file: 'fighter-standings.sql', data: source('supabase/migrations/202701020009_tournament_record_losses.sql') });
  }
  if (standings || queryOnly || lobbyRecords) {
    files.push({ file: 'tournament-lobby.sql', data: source('supabase/migrations/202701020012_tournament_lobby_portraits.sql') });
  }
  if (usernameSchema) {
    files.push({ file: 'username-spaces.sql', data: source('supabase/migrations/202612280001_username_spaces.sql') });
  }
  if (usernameSchema || process.argv.includes('--username-default')) {
    files.push({ file: 'username-default.sql', data: source('supabase/migrations/202612280006_username_default.sql') });
    files.push({ file: 'resolve-review.sql', data: source('supabase/migrations/202612280007_resolve_username_review.sql') });
  }
  if (claimUsername) {
    files.push({ file: 'claim-username.sql', data: source('supabase/migrations/202612290001_claim_username.sql') });
  }
  if (process.argv.includes('--check-leaderboard')) {
    const { playerProgress, loadState } = await import('../src/storage.js');
    files.push({ file: 'starter.json', data: JSON.stringify(playerProgress(loadState())) });
  }
  files.push({ file: 'upgrade.mjs', data: source('tools/player_lifecycle_release.mjs') });
  const buildCommand = directory && process.argv.includes('--check-signup') ? 'node upgrade.mjs --check-signup' : 'node upgrade.mjs';
  Object.assign(config, { buildCommand, outputDirectory: 'public' });
  files.push({ file: 'public/index.html', data: '<title>JiuQuest Settings</title>' });
} else if (process.argv.includes('--check-storage')) {
  files.push({ file: 'verify-storage.mjs', data: source('tools/verify_settings_storage.mjs') });
  Object.assign(config, { buildCommand: 'node verify-storage.mjs', outputDirectory: 'public' });
  files.push({ file: 'public/index.html', data: '<title>JiuQuest Settings</title>' });
} else if (process.argv.includes('--check-realtime')) {
  files.push({ file: 'verify-live.mjs', data: source('tools/verify_settings_broadcast.mjs') });
  Object.assign(config, { buildCommand: 'node verify-live.mjs', outputDirectory: 'public' });
  files.push({ file: 'public/index.html', data: '<title>JiuQuest Settings</title>' });
}
files.push({ file: 'vercel.json', data: JSON.stringify(config) });
console.log(JSON.stringify(files));
