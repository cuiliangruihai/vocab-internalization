# Learning

This context describes how vocabulary enters a learner's study set and how the learner's progress is understood.

## Language

**Learning item**:
A word, phrase, collocation, or sentence pattern that the learner intends to learn. Word books, reading, exams, and external tools can provide learning items.

**Learning item intake**:
The entry of a source expression into the learner's study set, either by the learner's action or by a daily draw from the selected word book. It creates a learning item or reuses the learner's existing item for the same normalized expression.

**Learning item origin**:
The source through which a learning item first entered the learner's study set. A later learner-directed import can change its queue order without replacing that origin.

**Word book**:
A fixed, ordered vocabulary source that tracks the learner's progress through its entries. It provides words for learning, while a deck defines the scope of a chosen study set.

**Deck**:
A learner-defined set of learning items that determines the scope of a study set. A deck is separate from a word book and may combine items from different sources.

**Common word list**:
A saved combination of decks treated as one vocabulary set for progress and review.

**Word card**:
A focused view of one word or other learning item, opened for an immediate lookup or after a practice question to review its pronunciation and meaning. Viewing the card itself does not change the item's learning state.

**Contextual sense**:
The meaning a learning item has in the sentence or passage where the learner encountered it. It can be saved alongside the item's primary meaning without replacing it.

**Batch input**:
Adding several words, phrases, collocations, or sentence patterns in one action. Items may come from this app or an external tool such as a browser extension. A batch defaults to the core mastery goal, which may be changed for the batch or for individual items.

**Waiting queue**:
Learning items the learner has decided to study but has not yet scheduled into a day's study tasks. Valid imported items enter this queue automatically.

**Daily study load**:
The learner sets one daily target and hard cap for new learning and due reviews. Defaults are 30 and 40 learning units. The plan reserves one third of the target, rounded up, for new items. Due reviews use the other capacity first. A review at least three study days overdue may replace a reserved new item and may use capacity above the target, up to the hard cap. Reviews are randomized within the plan. The count refreshes daily at 04:00 in the learner's local time zone, defaulting to Asia/Shanghai. The system may recommend a different total but does not change it automatically.

**One-day study-load increase**:
A learner-chosen increase of five or ten learning units to one study day's plan. It applies only to that study day, does not change the recurring daily study load, and may exceed its hard cap.

**Queue order**:
Explicitly imported items are scheduled before items automatically drawn from a selected word book, including when an import reuses an item already waiting from that book. Marking an item as known or boosting a skill does not change its queue order. Word-book items follow the book's order.

**Learning progress**:
The progress view reports counts by learning status, waiting-queue size, and today's plan completion measured in both learning items and practice prompts. A learning item is “学习中” after it first starts and becomes “阅读掌握” when its reading score reaches 80.

**Practice round progress**:
The count of distinct learning-item skill goals answered correctly in the current practice round, divided by the number of goals in that round. It measures round completion, not mastery.
_Avoid_: Remembered words, mastered words

**Recognition goal**:
A learning goal focused on recognizing a word's meaning in reading and listening.

**词义选择题**：
给出一个英文词和多个中文释义，由学习者选择相符的释义；选择“不知道”按答错处理。

**Standalone self-report**:
Marking a practice form as known outside a practice unit adds self-report evidence before the time multiplier. The “我认识” action while reading changes only reading score; it does not establish ability in another form.

**Reading self-report**:
Marking a word as known while reading outside a practice unit adds 8 points to its reading score before the time multiplier. It does not change listening, spelling, speaking, or usage scores.

**Core mastery goal**:
A learning goal that includes reading, listening, spelling, speaking, and using the word.

**Per-word practice focus**:
The learner chooses one primary practice form for each learning item and may add other forms, such as reading, listening, or spelling. New learning uses the primary form. A review includes every selected form that is due; when multiple forms are due for one item, they are combined into one learning unit. A wrong answer returns the same item and form to today's practice queue until it is answered correctly. Each selected form has its own 0–100 score and review date.

**Practice-form evidence**:
The system keeps practice records and an independent 0–100 score for each selected form. A system-checked correct answer changes that form's score by +12, an incorrect answer by -12; a self-rating success changes it by +8, almost by +2, and failure by -8. A result before the review due date has half effect; a result on time or up to two study days late has full effect; a result at least three study days late has 1.5 times the effect. Values stay between 0 and 100. For the same item, form, and study day, incorrect retries deduct points at most once; a correct retry still adds points.

**Reading mastery milestone**:
An item becomes “阅读掌握” when its reading score reaches 80. This status does not end reviews, and it returns to “学习中” if the reading score later falls below 80.

**Ability review interval**:
Each ability has an independent due date. Its first completed practice schedules the next review one study day later. Later practice updates the ability score, then selects an interval from that score: 0–39→1, 40–49→2, 50–59→4, 60–69→7, 70–79→14, 80–84→30, 85–89→60, 90–94→120, 95–97→240, and 98–100→365 study days. Intervals use the daily 04:00 boundary.

**Study day**:
A calendar day that starts at 04:00 in the learner's local time zone. Review intervals and overdue time use whole study days, not elapsed 24-hour periods.

**Learning unit**:
One new learning item or one review of an item that is due. Each counts once toward the daily study load, regardless of the number of prompts or practice forms included. Multiple prompts for one form are averaged before its evidence value is updated.

**Ability score**:
Each selected ability has its own 0–100 score, rather than one aggregate score for the word. Results after longer review gaps have more effect, while time passing alone does not change the score. Handling additional meanings is out of scope for the current design.

**Reading-score learning status**:
The item is “新建” until learning starts, “学习中” after it starts while reading score is below 80, and “阅读掌握” at reading score 80 or above. Queue membership and due-review timing are scheduling properties, not additional statuses.

**Duplicate input**:
An input that matches an existing learning item after case and whitespace normalization, with straight and curly apostrophes treated alike, reuses that item and preserves its learning progress. Inflected forms remain separate learning items.

**Canonical learning item**:
The oldest learning-item row retained when historical duplicates are physically consolidated. Its ID remains the stable reference for the merged item.

**Practice-ready item**:
A learning item needs a Chinese meaning before it can be scheduled for practice. If import lookup cannot supply one, the item remains in the waiting queue marked as needing a definition.
