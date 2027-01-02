# JiuQuest Deployment

## GitHub Pages

This app is configured for GitHub Pages with the custom domain:

```text
jiuquest.com
```

The app ships `public/CNAME`, so Vite copies `CNAME` into `dist/` during build. The GitHub Actions workflow in `.github/workflows/deploy-pages.yml` builds the React app and deploys `dist` to GitHub Pages on every push to `main`.

Open games on jiuquest.com check `release.json` every two seconds while visible and when returning online or to the tab. A newer Pages run must match the source commit and run ID in the new HTML and have a reachable game bundle. The game then switches automatically, keeping the URL and current public section. A cached page with a missing entry script retries once.

After the usual progress save, the game writes a one-use checkpoint in the tab's session storage. It carries the match, including the opponent, exchange history, step order and remaining milliseconds, plus the selected Training drill and step order. Only the same player and fighter can resume. The clock pauses during the switch until player data and the published settings are ready. A changed timer, opponent or move availability then follows the usual live rules. Completed matches keep their result without awarding it again.

If the checkpoint cannot be verified, the current game stays open. Admin editing, dialogs, account recovery, unsaved changes and a required Training video in progress defer the switch. A tab running a build from before match recovery was introduced must reach its original safe update point once.

Run `node --test tests/releaseUpdate.test.js` and `node tools/check_release_update.mjs` to test switching between builds without contacting the live game.

## Resuming unfinished matches

Sign in before starting a match to continue on another device. Wait for **Progress saved to your account**, then sign in to the same account on the other device. The Academy restores the opponent, position, score, history, mode, ordered steps and time left. A device already signed in checks for newer progress when it returns to the foreground. If both devices play at once, an older save cannot overwrite the newer one. **Continue here** loads the newer account save after confirmation.

The selected fighter carries one private `arenaMatch` in the existing versioned account save. The game saves actions, countdown ticks and the time left when the app is hidden. Completing a match replaces the checkpoint and updates the record in one write. Confirming **End match**, clearing progress or switching fighters also clears the checkpoint. A save must match the selected fighter and their completed match count. Public standings contain no unfinished match data.

Each browser keeps a separate guest match and a local backup per account. Guest recovery requires the same browser or installed app. The clock pauses while away and resumes after the roster and published settings load. If the connection drops, use **Retry save** on the original device and confirm the sync before switching. Only a confirmed account save can travel between devices.

Run `node --test tests/arenaMatchSave.test.js tests/playerAccounts.test.js tests/playerSync.test.js tests/releaseUpdate.test.js`, `node tools/check_match_resume.mjs` and `node tools/check_cross_device_match.mjs` for refresh, tab close, browser restart, handoff and conflict checks. The browser fixtures use isolated accounts on loopback.

Routine pushes run the Academy outcome and saved-progress tests, validate the licensed packs and build the site. The release build verifies the Unity files, entry point and production domain. The build uploads one Pages package. A newer push can replace an unfinished build while an active publication finishes. Confirm publication by matching [release.json](https://jiuquest.com/release.json) to the release commit and Actions run.

For a full regression run, open **Actions → Deploy JiuQuest to GitHub Pages → Run workflow** and check **Run the full Node and browser suites without publishing**. This runs separately on Windows and saves browser evidence. Leave the box clear for an approved manual deployment from `main`.

For a scoped release while other merged changes await publication, branch from the live `release.json` commit and merge the reviewed PR with a merge commit. A `Pages-Source: <full PR head SHA>` trailer in that merge commit selects its second parent for the production build. The workflow tests and builds that checkout, and the existing `github-pages` environment publishes from `main`. The live receipt identifies the deployed source in `commit` and the Actions revision in `workflowCommit`. Without the trailer the workflow builds the triggering revision as usual.

## JiuQuest Tournament

Open [Tournament](https://jiuquest.com/#tournament) or choose **PvP** on a phone. Signed-in players can see each lobby fighter’s public name, fighter portrait, availability, belt, stripes, skill points, Tournament wins, losses and win rate before joining. Skill points use the fighter’s full leaderboard score, including training, Academy and Tournament results, even for unranked fighters. The account service applies published weights and shares the same saved fighter appearance as the leaderboard. Players can see the portrait and rank without access to the fighter’s private save. The percentage uses the same Tournament record as the leaderboard, including losses by forfeit or disconnect. A new fighter shows 0 W, 0 L and a dash until the first win or loss. Only the two participants receive match data. The account service validates choices and resolves each exchange using Academy scoring, unlocks, counters and published technique settings.

**Admin → Academy mode and timers → Tournament** accepts 1 to 120 seconds per exchange and defaults to 30. Publish changes to apply them to new matches. Both fighters share a server deadline to select and order a technique. A missed turn scores zero. Two consecutive missed turns while connected end the match without credit. A submission ends the match immediately. Otherwise the leader after ten exchanges wins. Draws earn no points.

If a player leaves Tournament, the server pauses the exchange after six seconds without contact. It keeps submitted moves sealed and resumes the clock when both players return. More than two minutes since the last check-in counts as a disconnect. A confirmed forfeit is immediate. The fighter who stays receives a completed match and a full Tournament win, currently 118 points. The departing fighter records one loss and loses 33 points at the current rates. If both players time out, each records one loss and receives the penalty. Leaving an unpaired lobby is free. If both browsers close, the next standings read or lobby entry settles any expired matches.

The service records each completed decision once for both fighters. The leaderboard applies the current Legendary rates with the maximum opponent bonus, then adds 5 for a win or 2 for a loss. These defaults award 118 and 33 points respectively. Server records stay separate from local Academy records and training repetitions. Publishing scoring changes reprices them along with other standings.

Each stored penalty adds one match and one loss to the fighter's record. It earns no completion points, ordinary loss bonus or tie-break credit. Leaderboard rows and profiles use those totals for win rates. Insights combines the fighter's local Academy record, including starter history, with their own Tournament results. The Academy progress bar continues to track Academy matches only.

On a project with the Top 100 and online players installed, deploy the package from `node tools/settings_release.mjs --tournament` once. This installs [matchmaking](supabase/migrations/202701020004_tournament.sql), [forfeit and disconnect handling](supabase/migrations/202701020006_tournament_penalties.sql), [wins on forfeits and disconnects](supabase/migrations/202701020008_tournament_exit_wins.sql), [Tournament standings](supabase/migrations/202701020009_tournament_record_losses.sql) and [lobby portraits, records, belts and skill points](supabase/migrations/202701020012_tournament_lobby_portraits.sql) without rewriting progress.

For an existing installation with Tournament standings and penalties, deploy `node tools/settings_release.mjs --tournament-lobby-records` to update only the private fighter lookup. Verify the lobby record, portrait, rank, scoring input and access checks in the build log, then deploy the regular package.

On a project that already awards wins on forfeits and disconnects, deploy `node tools/settings_release.mjs --tournament-record-losses` to replace only the standings query. It counts existing penalties as losses without changing points or replaying any awards. Check the standings verification in the build log, then deploy the regular package. Run `node --test tests/tournament.test.js tests/leaderboard.test.js` and run [matchmaking](supabase/tests/tournament.sql) and [score](supabase/tests/tournament_standings.sql) fixtures only on an empty isolated database with all migrations installed.

## Shared Academy timers and move availability

In **Admin Console → Academy mode and timers**, choose the **Default Academy mode** and select **Publish changes**. Easy is the initial default. Each timer accepts whole seconds from 1 through 120. Easy, Traditional and Legendary start at 30, 20 and 10 seconds respectively. The default mode, timers and move availability share one draft. A published time limit applies immediately to moves already on the clock in that mode. The timer counts from the original start of the move. Extending or shortening the limit preserves the player's step order. A limit shorter than the time already spent submits the sequence once with no speed bonus.

The published default is preselected on each fresh Academy visit. Players can select another mode until they choose their first technique. Changing the default switches open matches to the new mode, including its timer and point values. Other edits preserve each player's mode. Disabling the selected move or making it ineligible returns the player to move selection in the same position without awarding the exchange. If the move stays legal, its current starting positions, endings and scoring weights apply when it resolves.

Choose **Save Academy weights** to publish **Academy Outcome Weights**, **Move Category Multipliers** and the two combat percentages together. These values apply to guests and signed-in players. Academy exchanges and Insights read the latest confirmed settings. Tournament matches use the settings from when both players joined. Earlier device-only weights do not override published settings. Timer, scoring and move drafts remain separate.

**Defend Position strength** ranges from 0% to 200%. The default of 100% preserves the regular score for players and computer opponents. The slider scales only Defend Position before rounding and the 100% cap. The broader **defense** multiplier affects all moves in that category. The preview uses the selected fighter's belt, match count, and draft weights. A fourth consecutive defense still forfeits the exchange.

**Takedown bonus vs. strikes** ranges from 0% to 100% and defaults to 50%. When a standing takedown meets a legal punch or kick, this relative bonus increases the takedown score before the speed bonus. At 50%, a 40% score becomes 60%. At 0%, the takedown keeps its original score. Run `node tools/test_combat_weights.mjs` to verify both controls and live updates across two isolated browsers.

**submissionSpeed** defaults to 1 and ranges from 0 to 2. A completely correct order earns up to 12 percentage points times this weight, in proportion to the fraction of the current time limit left. At 1, submitting in 10 of 30 seconds adds up to 8 points. Before the bonus, timed moves are capped at 100 minus 6 times the weight so a faster answer can still help at high accuracy. The final rate caps at 100%. The Academy shows elapsed seconds, the actual bonus after rounding and the change in success rate for each timed exchange. Exchange history keeps the time and bonus. Automatic submissions show the full timer and a zero bonus.

Incorrect orders and timeouts earn no bonus. Set the weight to 0 to restore the original rates. The setting leaves immediate position changes, opponents, training and leaderboard point values unchanged.

On jiuquest.com, Admin checks the existing access code with the JiuQuest Settings service. In Move availability, set Training, Academy and Insights independently and choose **Publish changes**. Edits stay in the open panel until published. Hiding a move preserves reps, belt progress and match history. Academy eligibility still depends on position, unlocks and the opponent's available responses.

In **Admin Console → Move availability**, choose **Positions** beside a technique. Set **Ending position** for the technique, then choose a different ending under any checked starting position. For example, Rear Takedown can lead to Top mount from Standing and Top side control from Rear clinch control. **Use default** follows the technique's ending. **Keep current position** retains both roles. An explicit choice stays fixed when the technique's default changes.

Choose **Apply to draft**, preview the routes in the flow chart, then **Publish changes**. Applying removes individual endings for unchecked starts. **Restore defaults** resets all starting and ending choices for that technique. Endings use the performing fighter's perspective. When the opponent ends in Top mount, the player ends up Under mount. The third successful standing strike still triggers a knockdown.

Clearing all starting roles removes a move from Academy play. The Academy switch must also be on, and counters still require a matching attack. Ties and defended submissions leave the position unchanged. Successful submissions still finish the match. Academy overrides reuse the lesson film and leave Training and unlock requirements unchanged.

Every paired RotoEdge technique defaults to enabled in Training, Academy and Insights. An explicit Admin setting takes precedence for its section. Register new animations and any new lesson data together in [the technique library](unreal/ArmbarWeb/README.md#register-a-technique). Hip Toss is a blue-belt takedown available from standing. Elbow Escape with Fish Hook starts under mount and finishes in closed guard. Guillotine Defense earns side control against a Guillotine Choke. An admin can opt any curriculum move back in, including the four white belt basics.

For Academy use, each fighter needs five clean reps and one complete viewing of that technique’s Training video. Either can come first. Reaching five reps first opens a reminder with **Watch now** and **Later**. A player can also choose **Watch to unlock** from the lesson. The video can be paused and resumed. Skipped sections, Academy replays and still pictures do not count. Training completion is saved with that fighter and cleared on a progress reset.

Previous saves and starter fighters keep their reps, ranks and records. Earlier video views were never recorded, so each filmed technique needs one viewing. The five-rep reward and belt progress stay unchanged. Techniques without a Training video retain their rep requirement. Academy basics and immediate position changes remain available under their existing rules. Run `node tools/test_training_watch.mjs` to check both unlock orders and reloads on desktop and phone layouts.

Open **Admin Console → Technique flow chart** or select a technique name in **Move availability**. The chart follows the same role and counter rules as the Academy. Switch roles to see the other fighter’s options. **Academy only** filters the chart to enabled techniques and any positional actions needed to continue. This view assumes full training and reflects unpublished availability edits while the draft is open. Exploring it never publishes changes.

The first fighter on a fresh account uses the player’s username and starts with 300 clean reps across ten Academy techniques and a 75–45 record. Players can rename this fighter anytime in Profile or Account. Guests and older accounts without a username start with Gus. Adding a username later updates the active fighter. Returning players keep their fighter names and selection. When a new player imports guest progress, the active Gus starter takes the username and custom names stay intact. Ryon remains selectable. If Gus is missing or renamed, the roster offers a fresh Gus alongside the saved fighters. A full six-fighter roster gets an extra slot reserved for Gus. The last Gus cannot be deleted. An existing Gus keeps his appearance and progress, including a deliberate reset. Only saves from before the starter was introduced receive a one-time credit on an existing Gus. Insights uses the same training and match weights as Academy scoring.

In **Admin Console → Blocked words**, search for a word and select its × to remove it, or enter a word and select **Add word**. **Save changes** updates the same list for usernames and fighter names without publishing other drafts. The list starts with the built-in words. Saving an empty list disables word matching. Entries use up to 28 letters or digits after normalization, with up to 256 entries. Short entries can match many names. The game reserves the starter label Gus and the fallback label Challenger. The game downloads the list for local checks, so keep private information out of it.

Each successful admin settings save sends a live notice to open games. The game requests the latest confirmed settings immediately, including when the live connection opens or reconnects. No page reload is needed. A suspended device catches up when the game resumes. Personal song choices, mute, opponent selection and guest fighters stay on the device.

The settings service sends just the settings and rival revisions through Supabase Realtime after the conditional storage write succeeds. The game listens on `/api/settings-events` using server-sent events. The browser never needs Supabase credentials. The stream rotates every four minutes. If the stream is unavailable, all visible screens check every two seconds. Healthy streams have a safety check every 10 seconds in the Academy and every 30 seconds elsewhere. Offline devices use the last confirmed copy and check again on reconnect.

### Shared music library

In **Admin Console → Music Generator**, choose **Save music settings** to publish the library, default track and game volume. The default applies until a player chooses a track. Hiding or deleting a selected track switches the player to the current default. Older local libraries are never uploaded automatically. Check the title and use whole BPM from 90 to 180. Audio files must use a site path or a public HTTPS URL without credentials, a query or a fragment.

Only the authenticated music editor receives hidden tracks, sources and notes. Player settings and the browser cache include only visible tracks and playback fields. The library and Academy weights use separate saves with the shared settings version and storage ETag. Deploy the standard settings service package before Pages. Run `node tools/test_platform_settings.mjs` for the isolated two-browser save, retry, conflict and privacy checks.

### Shared Academy rivals

In **Admin Console → Non-Player Characters**, **Add Rival**, edits to a rival (including difficulty) and removals save automatically for guests and registered players. Select **Save character** under a rival to submit pending edits immediately or verify that the server already saved the current roster. The button confirms success in that editor. If a save fails, the edits stay available to correct or retry. The first edit shares the current roster. Before that first edit, **Share current roster** can publish existing rivals from the admin’s browser.

Open Academy matches show the latest saved name, rank and appearance for the same opponent, including during a timed move and on the result screen. Saved difficulty changes immediately update the points preview and any unresolved exchange, including a move already on the clock. Belt and stripe edits immediately affect available replies and resistance. A belt edit also updates the promotion challenge if the player was ready at the start. Earlier exchanges stay intact. Match points use the difficulty and mode at the finish. A removed rival disappears from selection immediately. Players already fighting them can finish against their last saved settings or restart with another rival. A temporary promotion opponent stays local to that fighter.

The settings endpoint stores the roster with a separate `rivalVersion`. An authenticated roster update sends only `rivals` and `rivalVersion`, preserving any unpublished timer or scoring draft. The service checks the roster revision and storage ETag before replacing it. A stale admin must load the newer roster before editing again. Run `node --test tests/rivals.test.js tests/moveAvailability.test.js tests/storage.test.js` and `node tools/test_shared_rivals.mjs` to check validation, sync and device isolation.

## Defensive position changes

**Defend Position** is a one-tap choice in Academy and Tournament. A success keeps the position, roles and strike counts for the next exchange. The usual defensive scoring applies. When both fighters defend, the exchange is tied unless only one has exceeded the limit.

Each fighter gets three consecutive attempts, including misses. Attempt four and further consecutive attempts concede the exchange. Playing a different move resets the count. The optional three-step **Protect Your Position** shares this count. Academy rivals can also defend. Run `node tools/test_arena_defend.mjs` for desktop and phone checks. Deploy the standard settings package for Tournament and the Pages build for Academy and the player controls.

Rear Takedown and Standing Headlock Defense can start from standing. Headlock Escape 2 is available underneath side control. All three lead to top mount on success. From top mount, Lion Killer or Rear Naked Choke can finish the match. Each technique retains its original Training setup, film, five-rep unlock and Admin availability switch.

Every new Academy match begins with both fighters standing. **START**, **Restart match** and **Open Academy** use the same opening. **Open Academy** resumes an active match in its current position. Saved fighting stances still apply. A fighter who has only unlocked ground techniques can use **Drag to Guard** to try to reach the ground in the first exchange.

From **Top in guard**, select **Break Guard and Stand Up**. This costs one exchange with a flat 50% success chance. A success leaves you standing over the seated opponent. A miss allows their usual response, including sweeps and submissions. There is no ordering sequence, training credit or guard-break animation.

After a successful guard break or **Hook Sweep**, you are standing over guard. **Enter Their Guard** keeps you on top inside closed guard. **Pass Guard to Side Mount** attempts to move past their legs into top side control. Both options cost one exchange. Entering guard has the defensive bonus and passing uses the normal pass weight.

From **START**, choose **Sit to Open Guard**. On success, **Prepare Next Action** offers learned sweeps while the opponent is standing. Players with fewer than five clean reps can use **Train Hook Sweep** to practice the technique and return to the same match.

**Stand Back Up** uses one exchange from bottom open guard against a standing opponent. It uses the standard transition weight of 88 without the defensive bonus. The opponent can still pass guard or counter the rise with a Double Leg Takedown or Mat Tackle if enabled. A successful return to standing continues the current match.

During a match, look under **Defensive position changes**. From top mount, slide to side mount or switch to guard. From either pin, **Pull into Your Guard** puts the player on the bottom to attack from closed guard. **Enter Their Guard** keeps the player on top. Either fighter role in closed guard can move to half guard without changing who is on top.

Sitting down and giving up control use one exchange immediately and leave the rival’s usual responses available. The base weight is 140 compared with 88 for standard Academy position actions, with 12 extra scenario points against a submission. Difficulty, variance and Admin settings still apply. A successful change can stop a submission. It does not award reps or finish the match. Run `node tools/test_arena_defensive_switches.mjs` to check both roles on desktop and mobile.

## Online players

Select the online count beside Privacy to see players with JiuQuest open, including unranked accounts. Signed-in players appear once across tabs and devices. The list uses a shared username or the selected fighter’s public name. It never shows email addresses. Each guest tab counts anonymously when it opens. Privacy → Show me in Online players controls this browser separately from play history. A previous history opt-out initially hides presence. Browser privacy signals and test mode also hide presence without blocking the list.

JiuQuest checks in every 15 seconds while visible and requests a check-in every 30 seconds in the background. No input is required. Leaving the page removes the tab and signing out revokes that session’s entries. If the browser suspends the tab, loses its connection or misses the departure, the entry expires 150 seconds after the last successful check-in. It renews when the tab can connect again. The service stores transient tab IDs and expiry separately from play history, with no public identifiers or last-seen times.

For an existing account service, deploy the files from `node tools/settings_release.mjs --presence` once to install the [presence migration](supabase/migrations/202701020001_presence.sql) and [background expiry update](supabase/migrations/202701020003_open_tab_presence.sql) and verify access. Deploy the standard package next, then Pages. Run `node --test tests/presence.test.js`, `node tools/test_presence.mjs` and the [isolated database checks](supabase/tests/presence.sql).

## Fighter leaderboard

Overview shows the first five ranked fighters. **Show top 100** opens a scrollable dialog with up to 100 qualifying fighters. A green dot by each portrait means that fighter’s owner is sharing their online status. All ranked fighters on that account share the same status. The owner’s Active label identifies the selected fighter. By default each confirmed account can place its two highest-scoring fighters with positive scores. The service applies this limit before assigning places, so other eligible fighters fill the remaining spots. Fighters outside the account limit retain their own scores and appear unranked to their owner. Each entry shows that fighter’s face, name, belt and stripes. Ties go to more wins, then more completed matches, earlier registration and finally stable account and fighter IDs. Archived accounts, pending activations and temporary-password accounts stay off the board. Signed-in players can see their active fighter’s summary above the table, even if that fighter is unranked. Their other fighters appear only when they qualify for the displayed places. Only the owner can see the active selection and private roster IDs.

The Top 5, Top 100, active fighter summary and fighter profiles show separate **Academy** and **Tournament** records. W means wins and L means losses. Each mode’s win rate is wins divided by wins plus losses in that mode, rounded to at most one decimal place. A dash means there are no recorded decisions or the breakdown is unavailable. Forfeits and confirmed disconnects count once under Tournament. Total matches and overall win rate include both modes.

Select a fighter’s face or name to see their full character, belt, stripes, overall record, records by mode and training stats. Profiles show all learned techniques at five or more clean reps. Mastered techniques appear once in a separate group at fifty reps. Training includes starter skills, while match records and scores exclude starter credits. The service limits the profile to the saved appearance, approved gi colors and emblem, total clean reps and known techniques with at least five reps.

Select a score in either table or the active fighter summary to see each count, its published point value and the points earned. The breakdown includes the Tournament bonus for each recorded Tournament result alongside Academy, Rank and Training credits. Counts and weights come from the same standings response. The service checks the sum against the ranked score before showing a breakdown.

In **Account → Username & leaderboard**, players can show just their fighter, add their username, or explicitly confirm display of their real email address. Shared usernames appear for every ranked fighter in the top 25. Confirmed email sharing applies only to the top 10. Fighter-only entries show no account details. The default for new and existing accounts is **Fighter and username**. A player without a username shows just their fighter until they add a username. Choosing **Fighter only** keeps that username private across sign-ins and renames. Profiles still awaiting a choice use the same default automatically, without a sign-in prompt. Changing the username requires the current password. The new name works for login, and a registered email continues to work. Private Auth aliases never appear as email addresses.

Signed-in players can rename their active fighter and username together from **Profile → Name** or **Account → Username & leaderboard**. A new username requires the current password and must be available. Entering the existing username in Profile only updates the fighter. Guests can still rename fighters locally. Signing in, switching fighters or changing visibility alone leaves custom names intact. The roster, Academy history, announcements and private leaderboard use the updated fighter name. When a player hides their username, the roster save keeps the synced name private and publishes the previous fighter name or Challenger. While Overview is visible, the leaderboard refreshes after account changes and with the 15-second online checks when signed-in players are present. It checks once a minute otherwise.

In **Admin Console → Leaderboard scoring**, set **Maximum fighters per account in the top 100** to a whole number from 1 to 25. Select **Publish changes** to apply the new limit or updated point values. This recalculates the standings from saved counts without affecting the Academy outcome algorithm. Each completed match earns 20 points by default. A win adds 5, plus 5 more on Traditional or 10 more on Legendary. Wins without a recorded mode get the base bonus. The defaults also award 100 per earned stripe, 500 per belt promotion, 1 per clean rep, 15 at five reps and 30 at fifty. Each fighter earns points from their own results, promotions and practice. Selecting another fighter leaves all scores unchanged. Clearing or removing a fighter affects only that fighter’s score. The starter records and bundled training on Gus and Ryon do not earn points.

The **Rival bonus per level above 20** defaults to 1. A win over a rival rated 83 earns 63 additional points, for a total of 88 on Easy, 93 on Traditional or 98 on Legendary. Under **Loss bonuses**, Traditional adds 2 and Legendary adds 4 by default. Each loss also adds 1 point per full 10 difficulty levels above 20. At difficulty 83 a loss earns 26 on Easy, 28 on Traditional or 30 on Legendary, including participation. Set all three loss rates to 0 to award just the match points. Previously recorded losses have no mode or opponent details and keep their original points. Each fighter saves the sum of levels above 20 from their wins, using the opponent at match time. A promotion guest uses the Academy base difficulty for their belt. Earlier wins without a recorded rating add zero levels. Editing a rival leaves completed results unchanged. Publishing a different rate recalculates existing recorded levels. A rate of 0 disables the bonus.

The Academy previews both outcomes above the opponent selector. Select **Win** or **Loss** to see the match points, mode and rival calculations, and any victory or promotion bonuses. After a match, select the points earned to review the rates in effect at the finish. Changing the next opponent or mode updates the preview. Run `node tools/test_arena_win_preview.mjs` to check the phone and desktop layouts with isolated settings.

Apply [the leaderboard migration](supabase/migrations/202612270001_leaderboard.sql), [the account settings migration](supabase/migrations/202612270002_account_settings.sql), [the fighter portrait migration](supabase/migrations/202612270003_leaderboard_portraits.sql), [the per-fighter standings migration](supabase/migrations/202612270004_fighter_standings.sql), [the score breakdown migration](supabase/migrations/202612270005_score_breakdown.sql), [the fighter profile migration](supabase/migrations/202612270006_fighter_profiles.sql), [the top 24 migration](supabase/migrations/202612280002_top_24_fighters.sql), [the top 25 migration](supabase/migrations/202612280003_top_25_fighters.sql), [the username sharing migration](supabase/migrations/202612280004_top_25_usernames.sql), [the belt progression migration](supabase/migrations/202612280005_belt_progress.sql), [the username default migration](supabase/migrations/202612280006_username_default.sql), [the pending profile migration](supabase/migrations/202612280007_resolve_username_review.sql), [the promotion match migration](supabase/migrations/202612280008_promotion_matches.sql), [the rival win bonus migration](supabase/migrations/202612280009_rival_win_bonus.sql), [the rival loss bonus migration](supabase/migrations/202612280010_rival_loss_bonus.sql) and [the per-account limit migration](supabase/migrations/202701010002_leaderboard_roster_limit.sql) after both player migrations. Projects already on the promotion match or rival win migration only need the standings query update to add the loss bonuses. For an existing project with account settings, use the package from `node tools/settings_release.mjs --rebuild-standings` to update the rank query and recalculate cached scores in a single transaction. Then deploy the standard package. This keeps existing player saves and account preferences intact. For the full setup, deploy the package from `node tools/settings_release.mjs --leaderboard` to install the standings query and recalculate each saved fighter’s counts in a transaction. This preserves progress and save versions. Rebuild with this option when changing the scoring curriculum or promotion thresholds. To update only the username default, deploy the package from `node tools/settings_release.mjs --username-default` followed by the standard package. This preserves saved choices on repeat deployments. For an existing Top 25 installation with [online players](#online-players) installed, deploy the package from `node tools/settings_release.mjs --standings-query` to [expand the board and add online status](supabase/migrations/202701020002_top_100_presence.sql) without rebuilding scores. Older settings default to two fighters per account. Finish with the standard package to remove the migration job. The service computes counts from versioned cloud rosters, including imported progress. It validates counters and modes but does not independently replay client matches. Clients cannot set their own score. Publishing weights requires Admin authorization.

Run `node --test tests/leaderboard.test.js tests/playerAccounts.test.js tests/playerSync.test.js tests/moveAvailability.test.js tests/storage.test.js`, then `node tools/test_player_accounts.mjs`. Run [the Top 100 and presence fixture](supabase/tests/leaderboard_presence.sql), [the standings fixture](supabase/tests/leaderboard.sql), [the account settings fixture](supabase/tests/account_settings.sql) and [the username fixture](supabase/tests/username_spaces.sql) only on an empty isolated database after all migrations. The optional `--check-leaderboard` service package applies the upgrade and exercises username changes, email visibility, starter scores, a Legendary win, address verification, password changes and deletion with two disposable accounts. It removes the test accounts and captures verification codes in memory without sending mail.

## Player accounts

Guest play works independently. The account controls appear when the production player API reports that accounts are enabled. A signed-in player's roster, appearance, selected fighter, training progress and match record sync to Supabase. The first sign-in to an empty account offers to copy an edited guest roster. Declining starts a fresh roster and leaves the guest save intact. A second device cannot silently overwrite a newer version. The player can use Retry sync to review a conflict and load the newer save.

With email delivery enabled, **Create account** asks for an email address and an available username in one form. The single-use link prefills the username on any device. The player can change it before setting a password. New passwords require at least eight characters and at most 72 UTF-8 bytes. Eight digits are enough. The service checks the name again before using the link and claims it only after email verification. Older signup links ask the player to enter a name. Players can log in with either the username or the verified email. **Log in → Forgot password?** requests a reset link. Signup and recovery use generic responses to keep email membership private.

An existing email account without a username must choose one at its next password login. A required temporary password change comes first. Closing the username prompt leaves the player signed out. The new name applies to the active fighter and keeps the roster, match history, training and leaderboard privacy choice. Existing sessions continue until the player signs out or the session expires. The next login accepts either the username or the email address.

For an existing service, deploy the package from `node tools/settings_release.mjs --claim-username` once, then deploy the normal package. This adds the [first username function](supabase/migrations/202612290001_claim_username.sql) without editing any player records at release time. The function saves the username and any existing fighter rename in a single transaction. Run [its SQL fixture](supabase/tests/claim_username.sql) only on an empty isolated database after the migrations.

Run `node tools/test_email_starter.mjs` and `node tools/test_existing_email_username.mjs` to check signup, confirmation, first login, existing rosters, username conflicts, reload and repeat login on desktop and mobile. Both tests intercept account requests and send no email.

When email delivery is unavailable, the form falls back to username and password registration. Usernames are case-insensitive and allow single spaces between words. Each space counts toward the 3–24 character limit. The service checks new and changed usernames for profanity, including words within longer names and common substitutions. Older accounts can still sign in and change a flagged username. A flagged username stays off public standings. Username-only accounts have a private Auth identifier under `@players.jiuquest.invalid` until they verify an email address. The settings service resolves the current username to the correct Auth identity before checking the password.

Apply [the username spaces migration](supabase/migrations/202612280001_username_spaces.sql) after the standings migrations and before releasing the new API and game. On an existing project with per-fighter standings, the `node tools/settings_release.mjs --username-spaces` package applies just this migration before serving the API. The leaderboard upgrade package also includes it. Existing usernames and private identifiers stay unchanged.

**Account** shows the signup date and offers username, leaderboard privacy, email and password controls. **Add email** and **Change email** require the current password. Enter the eight-digit code sent to the new address in the same session within ten minutes. A replacement code, five incorrect guesses or a logout cancels the pending code. After confirmation the new address supports login and password recovery. The username still works, other sessions end and the new address stays private unless the player opts in again.

**Account → Delete account** warns that deletion is permanent. **No, keep my account** is focused by default and returns to Account. **Yes, continue** opens the confirmation form. The player must enter their current password, type `DELETE` and select **Permanently delete account**. This immediately removes that player's Auth identity, sessions, saved roster, progress and standing. Guest progress on the device is separate. Admin archiving remains available for reversible restrictions.

### Private gameplay history

**Admin → Play activity → View activity** defaults to the last 30 days of player events. Select **Players only → Outside Utah → Completed matches** to investigate potential interstate activity. Check **Passed training** separately. Expand a row for the build revision, signup time for an account, and earliest retained match and successful training timestamps. Times use the server receipt time in Utah local time. Summary counts reflect the filters. A guest session represents one browser session and may count the same person again.

**Admin → Player accounts → Manage accounts** lets an admin open an individual history or change the account classification for retained and future activity. Company accounts at `brocotech.ai` default to internal testing. Use **Mark as tester** for other testers. Use **Test mode for this tab** in Play activity before testing as a guest. It applies across sign-ins until disabled or the tab closes. Explicit test events remain tests when an account is reclassified. Known automation, preview and development events also count as tests. Unmarked human testing and some automation may still appear as ordinary traffic.

Only game actions generate events. A training event represents one submitted sequence, with pass or fail recorded separately. Opening a page, watching a demonstration, signing in, syncing, and importing a save do not create gameplay records. Old matches cannot be reconstructed. Treat the results as browser reports. A network location can reflect a proxy or carrier, and a completion is not independently replayed on the server. Check physical location directly before using a record as legal evidence.

The **Privacy** button beside save status controls new collection on this browser, including guests. Global Privacy Control and Do Not Track disable recording. The event table stores time, random event ID, account or guest session reference, action and outcome, technique or mode, build, test status and approximate Vercel country/region codes. No IP, GPS coordinates, email, request headers or account credentials are stored in the event table. The existing API rate limiter uses a separate short-lived hashed bucket. Guest IDs expire after 30 minutes idle and rotate on sign-in and test-mode changes. Account deletion removes its events. Events are visible for 365 days and older entries are purged on the next valid write. Firsts cover retained events only.

For an existing account service, release the package generated by `node tools/settings_release.mjs --play-activity` first. It applies [the private activity migration](supabase/migrations/202612290002_play_activity.sql) and checks service-only access. Follow with the standard `node tools/settings_release.mjs` package before deploying Pages. Set `PLAY_ACTIVITY_PAUSED=true` in the settings service and redeploy to pause ingestion while preserving reports and gameplay. Run `node --test tests/playActivity.test.js`, `node tools/test_play_events.mjs`, `node tools/test_play_activity_admin.mjs` and [the SQL tests](supabase/tests/play_activity.sql) in an isolated database. For a live smoke test only, set `JIUQUEST_VERIFY_ACTIVITY_COMMIT` to the published source SHA and run `node tools/test_play_events.mjs`. This creates three guest test records.

### Player administration

Open **Admin Console → Player accounts → Manage accounts** to manage players. The directory sorts by username, falling back to email for accounts without one. Numbering continues across pages of 25 and starts at 1 for each new search.

For an existing service, deploy the package from `node tools/settings_release.mjs --player-directory` once, then deploy the normal package. This installs the [private directory query](supabase/migrations/202701010001_player_directory.sql) and checks access. Add `--check-signup` to verify signup with an eight-digit password, login, reset and cleanup using one disposable test account and an in-memory outbox. Run the [directory SQL test](supabase/tests/player_directory.sql) only on an empty isolated database.

- **Add player** creates a username with a temporary password. The player must change it before playing.
- **Invite player → Send invitation** emails a single-use link to the specified address. **Create invite link** lets an admin share a private link manually. Replacing a pending invitation invalidates its previous link. The player sets a password and then logs in with that address.
- **Archive** revokes game sessions and blocks access while preserving progress. **Restore** reopens the account without clearing a login lock. **Delete** requires archiving first and typing the exact username or email. Deletion permanently removes the player’s Auth record and cloud saves.

1. Use a dedicated JiuQuest Supabase project. The directory lists the project's Auth users. Apply [the initial player migration](supabase/migrations/202612240001_player_accounts.sql), then [the lifecycle migration](supabase/migrations/202612240002_player_lifecycle.sql). Only the service role can execute the game RPC.
2. Enable email and password authentication, require email confirmation and set the Site URL to `https://jiuquest.com/`. The API requests single-use links from Supabase Auth and sends them through the configured mail provider. The game removes the URL fragment and submits the token when the player chooses a password.
3. In the production environment for `jiuquest-settings`, set `SUPABASE_URL` and a sensitive `SUPABASE_SECRET_KEY`. The legacy service role key is also supported via `SUPABASE_SERVICE_ROLE_KEY`. Keep these values out of Pages, local saves and source control.
4. To provision a pre-approved player, inject those Supabase values and `JIUQUEST_TEMPORARY_PASSWORD` from the vault into a one-time process and run `node tools/create_player.mjs <email>`. It refuses to overwrite a matching registration and requires the player to change the temporary password before accessing progress. Do not set the temporary password in the site or service environment.
5. Set `PLAYER_ACCOUNTS_ENABLED=true` in the service production environment and deploy the packaged service. Verify a confirmed login, save and reload on another device, and a password reset with an approved recipient. To suspend accounts without affecting guest play, unset the flag and redeploy.

### Outgoing player mail

Use a verified JiuQuest sending domain in Resend. Keep the website and inbound mail records unchanged. Add only the provider's sending records and turn off click tracking for authentication links. In the production environment of `jiuquest-settings`, store the domain-restricted sending key as sensitive `RESEND_API_KEY` and set `PLAYER_EMAIL_FROM` to a single sender address on the verified JiuQuest domain. Set `PLAYER_EMAIL_PAUSED=false` and redeploy the service. The status response should include `emailDelivery: true`. Test signup, a direct invitation and recovery with approved recipients. Confirm delivery in the inbox and that each link works only once.

If the provider is unavailable, set `PLAYER_EMAIL_PAUSED=true` and redeploy. Username registration, private invitation links, login and saves keep working. The optional lifecycle release tests use real Auth links with an in-memory outbox and never send test email.

Run `pnpm test:players` for the account API, sync and browser tests. Use [the rollback fixture](supabase/tests/player_lifecycle.sql) in an isolated test database. For an existing settings project with the initial schema, the optional `node tools/settings_release.mjs --player-lifecycle` package runs the upgrade once using the linked Supabase connection at build time. It checks signup, provisioning, invite acceptance, login, archive, restore and deletion with disposable players. Routine releases use the standard package without that flag.

Player sessions last 12 hours and use a tab-scoped token. Ten consecutive failed logins lock the account and revoke player sessions. A successful login clears the counter. Under **Admin Console → Player accounts**, a signed-in administrator can change the threshold from 1 to 100, search the directory, unlock a player or request a password reset email. A completed password reset clears a lock and ends previous sessions. Sending a link alone leaves the lock intact. Admin access continues to require the separate Admin code.

### Settings service

The standalone Vercel project jiuquest-settings serves https://jiuquest-settings.vercel.app/api/move-availability using the connected private jiuquest-settings-blob store. It uses project identity via BLOB_STORE_ID. Publishing checks both the version and the stored ETag. The separate `/api/players` endpoint uses Supabase.

Keep the uncompressed settings read so conditional writes use the original strong ETag. For a storage change, package with `node tools/settings_release.mjs --check-storage`. The deployment build uses a disposable private file to verify consecutive roster and settings saves, rejects a stale write and removes the file. It never edits the published roster.

Run `node tools/settings_release.mjs` to generate the Vercel deployment files from the service and current curriculum. Deploy those files to the settings project when the API or Academy defaults change. Each Pages release publishes `move-ids.json` with the game. For an authenticated edit to a newer technique, the service checks its ID against that published list. Adding techniques needs no separate API deployment. A GET should return `availability`, `arenaSeconds`, `defaultArenaMode` and `version`. A PUT without a session from the game origin should return 401. Older saves receive defaults for missing fields. Older clients can still publish moves without overwriting the timers or default mode.

Keep ADMIN_CODE_VERIFIER and ADMIN_SESSION_KEY in the production project's sensitive environment variables. To rotate access, generate a random 16-byte salt as lowercase hex. Derive 32 bytes with PBKDF2-HMAC-SHA256 using 600,000 iterations, the trimmed code as password and the UTF-8 salt text as salt. Save salt:hex_digest as ADMIN_CODE_VERIFIER and a fresh random 32-byte lowercase hex value as ADMIN_SESSION_KEY. Redeploy the service. Sessions last 30 minutes. The Pages build needs neither value.

The stream uses the existing settings project's `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. Use `node tools/settings_release.mjs --check-realtime` for a release that verifies message delivery on a disposable topic at build time. It leaves game settings untouched. Confirm the game origin receives a ready event and heartbeats on the production stream. Deploy the settings service before Pages.

Run `node tools/test_platform_settings.mjs` to check automatic updates in two independent browsers, overlapping saves and reconnects. Run `node tools/test_move_availability.mjs` for move, timer and scoring tests. Both use temporary credentials and isolated settings.

## Academy artwork

The arena uses original generated anime position illustrations, with reviewed body proportions, as settled outcome snapshots. They are not continuous motion capture or a frame-by-frame demonstration of every technique. `src/arena/outcome.js` owns physical top/control roles independently of the player's perspective.

Clean position plates live in `public/assets/arena/base`. `src/arena/appearance.js` maps per-athlete skin, hair, belts, patches and aura to authored coordinates; four isolated source fabric hues keep the two gi jackets and trousers independent. Hair/head atlas layouts live in `public/assets/arena/hair/atlas-layout.json` and `front-atlas-layout.json`; the overhead side-control view uses dedicated frontal hair. Replacing a position plate requires rechecking its coordinates and both participant roles, not simply replacing the PNG.

Before releasing artwork, inspect all eight positions with contrasting gi and skin colors, multiple hairstyles, and reversed control. Check the actual composed canvas for extra limbs, elongated necks/torso, detached hair, color leaking onto the mat, and mismatched athlete identity. The original illustration, clean plate, masks and visible result must agree. No external image generation service is called during gameplay.

## Required GitHub Settings

1. Create or open the GitHub repository for this project.
2. Push the local repo to the `main` branch.
3. Go to `Settings -> Pages`.
4. Set `Build and deployment` to `GitHub Actions`.
5. Set the custom domain to `jiuquest.com`.
6. After DNS validates and the certificate is issued, turn on `Enforce HTTPS`.

GitHub says DNS propagation can take up to 24 hours, and custom-domain HTTPS can take time to provision after the records are correct.

## Namecheap DNS Records

For apex domain hosting at `jiuquest.com`, add these host records in Namecheap Advanced DNS.

```text
Type   Host  Value                         TTL
A      @     185.199.108.153               Automatic
A      @     185.199.109.153               Automatic
A      @     185.199.110.153               Automatic
A      @     185.199.111.153               Automatic
AAAA   @     2606:50c0:8000::153           Automatic
AAAA   @     2606:50c0:8001::153           Automatic
AAAA   @     2606:50c0:8002::153           Automatic
AAAA   @     2606:50c0:8003::153           Automatic
CNAME  www   <github-user-or-org>.github.io Automatic
```

Replace `<github-user-or-org>` with the account or organization that owns the Pages repository.

Remove conflicting URL Redirect, Parking, extra A, extra AAAA, or duplicate `www` CNAME records for the same host. Extra records can block GitHub Pages verification and certificate provisioning.

## Browser Security

The public site stops showing "Not secure" after:

1. GitHub Pages custom domain is set to `jiuquest.com`.
2. Namecheap DNS points to GitHub Pages.
3. GitHub provisions the certificate.
4. `Enforce HTTPS` is enabled in GitHub Pages.

## Email Security Records

DMARC, SPF, and DKIM protect email sent from the domain. They do not control the browser padlock.

If `jiuquest.com` will not send or receive email yet, a defensive no-mail setup is:

```text
Type  Host    Value
TXT   @       v=spf1 -all
TXT   _dmarc  v=DMARC1; p=reject; adkim=s; aspf=s
MX    @       0 .
```

If the domain will send email through Google Workspace, Namecheap Private Email, Mailchimp, SendGrid, or another provider, use that provider's SPF and DKIM records instead, then keep DMARC aligned with the sending setup.
