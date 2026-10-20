# Frontend motion system

`MotionSystemProvider` is the app-wide seam. It publishes the CSS variables derived from `tokens.ts` and configures Motion for React to respect the user's reduced-motion preference. The reduced-motion rule also stops CSS animations, shortens CSS transitions, and changes CSS scrolling to `auto`.

`MotionPage` owns route presence and enter/exit behavior. Incoming pages mount immediately while ordinary outgoing pages leave the layout and fade. Exiting controls are inert and hidden from accessibility navigation. Focused practice pages and pages with an open dialog release their descendants immediately, so old keyboard handlers, portals and background locks cannot affect the next page. Navigation intent starts the same imports used by lazy rendering through `lib/routeModules.ts`. The app-level `LayoutGroup` connects the homepage task and practice panel through `layoutId="learning-session-paper"`.

Pass the existing route key and choose one entrance preset:

- `route` animates a standard page.
- `focused` keeps the practice frame visible while its paper and question own the entrance.
- `sequence` leaves the page entrance to the page's `.studio-enter-sequence` children.

`presets.ts` groups navigation, word-card, score and round-completion timings by scene. All preset durations are milliseconds; use `motionSeconds()` at Motion boundaries and `motionCssEasing()` for native animations. Keep atomic durations, springs and distances in `tokens.ts`. Each animated property has one owner: CSS for control states, Motion for shared layout and changing values, and the word-card controller for its surface and text geometry. The controller retains native animations for content opacity and the entrance of cards without a measurable origin.

CSS classes are the interface for reusable component motion:

- `.motion-interactive` for button-like state changes.
- `.motion-color` for color-only changes.
- `.motion-surface` for card shadow changes.
- `.motion-progress` for progress width changes.
- `.motion-semantic-*` for the semantic demo's longer, step-based transitions.

Controls inside `.motion-system` receive the shared control transition by default. Use a named class when a non-control element needs motion. Do not add Tailwind `transition-*`, `duration-*`, or a numeric CSS duration to application components. Add or reuse a token in `tokens.ts` first.

Keep JavaScript scrolling motion-aware through `getMotionScrollBehavior()` from `preferences.ts`. CSS scrolling uses `--studio-scroll-behavior`. For portals rendered under `document.body`, apply `motionCssVariables` to the portal root because it does not inherit CSS variables from the React DOM parent. Add portal descendants to the reduced-motion selector in `motion.css`.

`npm run build` runs `scripts/check-motion-tokens.mjs` first. This check rejects new numeric CSS motion times, direct Tailwind transition timing utilities, and missing or unused CSS motion variables.

The [approved direction](../../docs/design/visual-direction-interview.md) uses neutral editorial typography, layered paper and continuous spatial relationships. The task paper becomes the practice paper; words and correct meanings move into the card; readable content starts score motion; the returning card releases progress; settled final progress starts completion letters. These phases may overlap. Confirmed API results remain independent of the visual sequence, so closing early cannot cancel a score or completed goal.

The editorial theme publishes its neutral color variables on the document root in `editorial-studio.css`, so body portals share the same colors as the shell. The Tailwind `ui` palette derives from those variables; the optional theme supplies its own values. Homepage and statistics paper layouts have local styles in `pages/learning-continuity.css`. Primary actions use `--studio-accent-ink` over `--studio-green`.

Shared controls use press, focus and selection feedback. UiCard is a normal container; the provider sets motion tokens and the live reduced-motion preference. The former global light and click-spark overlays are no longer mounted.

[`ProgressMeter`](../components/progress/README.md) displays the reusable fold and aligned subset assets. Reuse it for completion and coverage; use ScoreRuler for ability evidence. The accessible values follow confirmed data immediately. Empty targets and unknown progress omit aria-valuenow. WakeSlider remains an input control with a visible marker and velocity-driven wake.

Practice uses `PracticeProgressFrame`: a shared OGL scene places the cube and thick grid track around the question. One MotionValue drives continuous rolling along a straight segment, with each quarter turn keeping its contact edge on the ground. Corners settle before turning. Confirmed completion updates the accessible count immediately; visual movement starts at the card's `returning` handoff, including cards that use the fallback fade. `onSettled(value)` reports arrival after any final turn. The same scene remains mounted for round completion, whose letters wait for that final arrival. Reduced motion closes the card directly and jumps to the next flat landing. Rendering stops when movement finishes. See the [progress contract](../components/progress/README.md).

The homepage places the shared vector LetterAssembly in a paper-letter composition and retains WakeSlider's tension input. Automatic assembly plays once per app session; clicking the letter always replays it. Independent examples keep automatic playback on mount. AnimatedNumber shows confirmed values immediately on mount and animates only later data changes. Ability scores use ScoreRuler; completion uses FoldProgress through ProgressMeter. Homepage and statistics data, skill entries, course entries, lookup and denominators retain their business meanings.

Reading practice passes its prompt word to WordCardModal as `originElement`. `useWordCardOriginMotion` measures the word, correct-meaning source and card. The surface expands from the answer row where available; independent text tracks move copies into the title and meanings without scaling the surrounding sentence. The leading text moves first, followed by the surface and remaining text tracks. Timings come from the `wordCard` preset.

The surface and each text track have separate MotionValues. Closing reads their current positions and velocities, stops the opening controls, and targets the origins. It does not restart from a completed entrance pose. ResizeObserver, resize and scroll events refresh geometry and the text copies' layout offsets, with all geometry reads preceding style writes. MotionValue changes queue a draw that only writes transforms and opacity; it never reads layout. There is no idle geometry polling loop. Cleanup stops controls and opacity animations, removes listeners and copies, and restores source and destination text.

`WordCardModal.onMotionPhaseChange` publishes these states, also exposed as `data-motion-phase`:

| Phase | Meaning |
| --- | --- |
| `opening` | The surface and text are moving into the card. |
| `readable` | Content opacity animations have completed; score motion may begin. |
| `open` | The card has reached its final state; fallback cards use a short fade. Reduced motion enters this phase directly. |
| `closing` | The card is returning or fading out. Score motion stops. |
| `returning` | A card exit has reached its handoff delay. Practice may release progress while source text returns or a fallback fade continues. |

The hook's `onClosed` callback runs after the exit finishes. An unmeasurable origin uses the short native entrance/exit and emits `returning` at the same handoff delay, so practice progress may resume before its fade finishes. Reduced motion enters `open` directly; a close started with reduced motion skips `closing` and `returning`. Turning reduced motion on during an exit finishes that exit without a handoff or a later `open` phase. Switching reduced motion off after mount does not replay an entrance. Opening locks the application background and body scroll. Standalone cards restore source focus; practice passes `restoreFocus={false}` and focuses the next question or completion action after closing. The [source-card example](../../docs/design/word-card-origin-prototype.html) uses this controller and sample score changes without submitting learning progress.

Reading practice uses `PronunciationWord`: clicking the word or pressing R replays its recording. Actual audio playback drives the letter wave; ending, interruption and errors stop it. Task changes abort pending playback, and reduced motion uses a static underline. Loading and errors remain accessible; listening questions retain their audio control to avoid revealing the answer.

Reading and listening answer cards pass the correct option's `.practice-answer-meaning` as `originMeaningElement`. Listening moves only Chinese meanings because the question does not display the English word. Spelling passes the entered text in `.cloze-display` as `originElement`; matched Chinese words inside the prompt are marked with `data-origin-meaning`. Only those fragments move, leaving the surrounding sentence visible. The origin hook measures matching Chinese substrings with a DOM Range and moves them into the corresponding `[data-word-card-meaning]` text. Punctuation and shortcut numbers stay in the option. The independent copies follow card reflow and return on closing, including interrupted entry. Wrong answers never become the correct card meaning; a spelling retry waits for the fully retyped word to render before opening. Reduced motion skips the copies; cleanup restores the source and destination text.

Speaking marks the Chinese prompt's meaning fragments in `.practice-speaking-prompt`. Revealing the answer renders `.practice-speaking-answer > span` before opening the card, so both English and Chinese use visible text as their origins. Clicking and keyboard reveal share that sequence. Opening the card does not submit a self-rating or advance progress.

Practice passes the confirmed result's final score and actual applied change to the word card. ScoreRuler starts from `new_skill_score - score_change`; after the card reports readable content, one MotionValue drives its number, transformed cursor and filled ticks over the 300 ms score preset. React commits occur at mastery-threshold changes, not every frame. `changeReady` holds the visual value until the card is readable and stops it when closing. A persistent signed badge reports the applied change, including `±0` at score bounds or on repeated mistakes. Accessible values report the confirmed final score immediately. Speaking self-ratings update an already open card without another entrance. Reduced motion shows final values and the badge directly. Performance and interruption checks are described in [the performance guide](../../docs/performance.md).

In development, a source-based dialog exposes `wordCardOriginMotion.seek(progress)`, where `progress` is clamped to 0–1. This stops the current geometry controls and positions the surface and text for start, midpoint and landing checks. Moving text is driven by MotionValues, so `Element.getAnimations()` no longer provides its displacement timeline. Use the controller probe for geometry; use normal playback to verify readability, `returning`, interruption and cleanup. Native content-opacity animations are still available through `getAnimations()`. The probe is removed on cleanup and omitted from production builds. Existing measurements in the performance guide describe their recorded runs; code changes alone do not establish new timings or frame rates.
