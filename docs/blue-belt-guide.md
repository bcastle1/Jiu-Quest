# Blue belt guide replacement

The blue belt catalog uses the approved `Jiu_Jitsu_Technique_Guide.docx` supplied on November 9, 2026. Its SHA-256 is `1c72bc9fd0d0a31193d043d5ea2b8ece060ea7a3d3b99abfbeb376c32dd78597`.

The imported guide contains 36 techniques, 35 scenario paragraphs, and 141 step paragraphs. Names retain the source spelling and case after removal of the leading lesson identifier. Step wording, punctuation, emphasis, and paragraph boundaries are preserved. The heel-drag variation retains its source labels `1., 2., 2.`; ordering/scoring uses paragraph identity, never those labels. Source editorial text, including `[confirm arm wording]`, is retained as supplied.

`tools/import_blue_belt_guide.py <path-to-docx> --check` verifies the generated source against the original without modifying it. The importer reads Word numbering and text runs and rejects unhandled structures. `blueBeltGuide.js` contains source text; `blueBeltPositions.js` contains the separate app classifications and arena rules.

The 13 category headers describe the performing player's starting position. Standing classifications for the guillotine sequence are inferred from its bent-knee lift and jumping defense steps. The Kimura scenario allows top or bottom. The Arena offers bottom guard and top side control. Training keeps the bottom guard sequence, and the paired film plays only from that setup. The second back-take sequence starts in its own bottom-side setup, separate from being pinned under side mount.

Equivalent technique IDs retain saved repetitions. New variations and the split back take have separate IDs. Removed entries stay in saved history but do not count toward current progression or appear as playable moves. Hip Toss adds a 37th blue-belt technique with five steps based on the RotoEdge animation. It appears under Standing and follows the regular five-rep unlock rule. The Arena continues in side control after the throw.

Each path is named for the belt it earns. White belts train the Blue Belt path. Each released, non-preview technique counts once at five clean reps. Temporary Admin visibility changes leave the path unchanged. Fighters earn stripes at 25%, 50%, 75% and 100%, rounded up to whole techniques. The 19 Blue Belt techniques give a White Belt stripes at 5, 10, 15 and 19 learned moves. After earning the fourth stripe, start a new Arena match and beat a Blue Belt or higher to earn Blue. Earlier wins, unfinished exchanges and matches started before the fourth stripe do not count. The leaderboard keeps points for all four stripes and scores the promotion separately. Starter credits remain excluded.

Later practice is saved. Omoplata Chain is currently the only released Purple Belt technique. A fighter who learned it early receives all four Blue Belt stripes on earning Blue. A separate match against a Purple Belt or higher must then be started and won for Purple. Empty paths cannot promote anyone. When releasing more techniques, rebuild the leaderboard counts as described in [Deployment](../DEPLOYMENT.md#fighter-leaderboard).

Arena position starts make each guide setup reachable. Standing headlock, rear clinch, standing over guard, and the back-take intermediate setup preserve both players' roles. Their existing reference images are explicitly labeled as general references because exact setup artwork is unavailable. Unsupported variations do not reuse unrelated animation clips.

The next exchange begins in the successful move’s ending position. Double Leg ends in side control, Hook Sweep ends standing over open guard, and Trap and Roll reverses bottom mount into top guard. The Arena shows each fighter’s role and the guide’s setup cue before selection. A counter requires its specific threat. Common opportunities affect the score only after the move passes the position check.

A successful submission ends the match. There is no exchange limit or points decision. A submission that wins the exchange below the existing 52-point threshold is defended and leaves the position unchanged. After the opening exchange, Arena basics provide a way forward for roles with limited follow-ups. They resolve immediately, carry no step sequence and give no training credit. Mount offers a basic cross collar choke when no other finish is available.

The Arena opens in Easy unless an admin has selected a different default. You can change modes before choosing your first technique. Easy gives 30 seconds, Traditional gives 20 seconds and Legendary gives 10 seconds by default. The timer starts when you choose each technique and applies equally to guide and basic moves. You can submit early or let the game submit the displayed order when time runs out. Admin can change the time for each mode.

Routine releases check saved progress and Arena outcomes. The [manual full run](../DEPLOYMENT.md) also covers the guide text, formatting, reachability, Unity playback and mobile layouts.
