# Frontend motion system

`MotionSystemProvider` is the app-wide seam. It publishes the CSS variables derived from `tokens.ts` and configures Motion for React to respect the user's reduced-motion preference. The reduced-motion rule also stops CSS animations, shortens CSS transitions, and changes CSS scrolling to `auto`.

`MotionPage` owns route presence and enter/exit behavior. Pass the existing route key and choose one preset:

- `route` animates a standard page.
- `focused` uses the shorter practice-stage entrance.
- `sequence` leaves the page entrance to the page's `.studio-enter-sequence` children.

CSS classes are the interface for reusable component motion:

- `.motion-interactive` for button-like state changes.
- `.motion-color` for color-only changes.
- `.motion-surface` for card shadow changes.
- `.motion-progress` for progress width changes.
- `.motion-semantic-*` for the semantic demo's longer, step-based transitions.

Controls inside `.motion-system` receive the shared control transition by default. Use a named class when a non-control element needs motion. Do not add Tailwind `transition-*`, `duration-*`, or a numeric CSS duration to application components. Add or reuse a token in `tokens.ts` first.

Keep JavaScript scrolling motion-aware through `getMotionScrollBehavior()` from `preferences.ts`. CSS scrolling uses `--studio-scroll-behavior`. For portals rendered under `document.body`, apply `motionCssVariables` to the portal root because it does not inherit CSS variables from the React DOM parent. Add portal descendants to the reduced-motion selector in `motion.css`.

`npm run build` runs `scripts/check-motion-tokens.mjs` first. This check rejects new numeric CSS motion times, direct Tailwind transition timing utilities, and missing or unused CSS motion variables.

The approved editorial theme publishes its neutral color variables on the document root in `editorial-studio.css`, so body portals share the same colors as the shell. The Tailwind `ui` palette derives from those variables; the optional theme supplies its own values. Legacy chart, video and study styles use the same semantic surface, text, border and state values. Primary actions use `--studio-accent-ink` over `--studio-green`.

Shared controls use press, focus and selection feedback. UiCard is a normal container; the provider sets motion tokens and the live reduced-motion preference. The former global light and click-spark overlays are no longer mounted.

[`ProgressMeter`](../components/progress/README.md) displays the reusable fold and aligned subset assets. Reuse it for completion and coverage; use ScoreRuler for ability evidence. The accessible values follow confirmed data immediately. Empty targets and unknown progress omit aria-valuenow. WakeSlider remains an input control with a visible marker and velocity-driven wake.

Practice uses `PracticeProgressFrame`: a shared OGL scene places the cube and thick grid track around the question. Each quarter turn keeps its contact edge fixed on the ground; corners settle before turning. Confirmed completion updates the accessible count immediately, while the visual advance waits for the word card to close. Reduced motion jumps to the next flat landing. Rendering stops when movement finishes.

The homepage uses the shared vector LetterAssembly and WakeSlider. Ability scores use ScoreRuler; completion uses FoldProgress through ProgressMeter. Reading practice passes its prompt word to WordCardModal as `originElement`. `useWordCardOriginMotion` measures the word and card, expands the card surface and moves a separate word into the title, then reveals the content. The shared `wordCard` easing starts slowly, accelerates, and settles over `wordCardOpen`; closing returns to the source over `wordCardClose`, including when interrupted during entry. It uses native transform and opacity animations, cancels them on unmount, and skips movement under reduced motion. Other word cards retain their short upward entrance and downward fade. Opening locks the application background and body scroll. The round completion sequence runs after the final practice goal; animations do not delay answer submission.

Reading practice uses `PronunciationWord`: clicking the word or pressing R replays its recording. Actual audio playback drives the letter wave; ending, interruption and errors stop it. Task changes abort pending playback, and reduced motion uses a static underline. Loading and errors remain accessible; listening questions retain their audio control to avoid revealing the answer.

Reading and listening answer cards pass the correct option's `.practice-answer-meaning` as `originMeaningElement`. Listening moves only Chinese meanings because the question does not display the English word. Spelling passes the entered text in `.cloze-display` as `originElement`; matched Chinese words inside the prompt are marked with `data-origin-meaning`. Only those fragments move, leaving the surrounding sentence visible. The origin hook measures matching Chinese substrings with a DOM Range and moves them into the corresponding `[data-word-card-meaning]` text. Punctuation and shortcut numbers stay in the option. The copies share the word's timing and easing, follow card reflow during the transition, and return on closing, including interrupted entry. Wrong answers never become the correct card meaning; a spelling retry waits for the fully retyped word to render before opening. Reduced motion skips the copies; cleanup restores the source and destination text.

Speaking marks the Chinese prompt's meaning fragments in `.practice-speaking-prompt`. Revealing the answer renders `.practice-speaking-answer > span` before opening the card, so both English and Chinese use visible text as their origins. Clicking and keyboard reveal share that sequence. Opening the card does not submit a self-rating or advance progress.

Practice passes the confirmed result's final score and actual applied change to the word card. ScoreRuler starts from `new_skill_score - score_change`; its number, cursor and filled ticks move together using the number token, after the card entrance finishes. A persistent signed badge reports the applied change, including `±0` at score bounds or on repeated mistakes. Accessible values report the confirmed final score immediately. Speaking self-ratings update an already open card without the entrance delay. Reduced motion shows final values and the badge directly; closing cancels the animation.
