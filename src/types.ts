export type SkillName = "reading" | "listening" | "spelling" | "speaking" | "usage";

export type CollectionSkillMastery = {
  counts: Record<SkillName, number>;
  threshold: number;
};

export type WordBookMatch = {
  id: string;
  name: string;
  is_active: boolean;
};

export type WordBook = {
  id: string;
  name: string;
  source_path?: string;
  total_words: number;
  is_active: boolean;
  daily_new_goal: number;
  started_at?: string;
  matched_items: number;
  mastered_items: number;
  skill_mastery?: CollectionSkillMastery;
  reading_mastered_items?: number;
  fully_mastered_items?: number;
  today_new_items: number;
  remaining_words: number;
  estimated_days: number;
  coverage_percent: number;
  mastery_percent: number;
  reading_mastery_percent?: number;
  fully_mastery_percent?: number;
  sample_words: string[];
  next_words: string[];
};

export type WordBookEntry = {
  text: string;
  position: number;
  item_id: string | null;
  meaning_zh: string | null;
  phonetic?: string | null;
  phonetic_parts?: string | null;
  example_sentence?: string | null;
  example_translation?: string | null;
  enrichment_status?: "pending" | "running" | "completed" | "failed";
  reading_score: number;
  quick_reviewed: boolean;
  skills: Partial<Record<SkillName, number>>;
};

export type WordBookEnrichmentStatus = {
  book_id?: string;
  status: "idle" | "running" | "pausing" | "paused" | "completed" | "failed";
  total: number;
  completed: number;
  failed: number;
  completed_total: number;
  pending_total: number;
  failed_total: number;
  started_at?: string | null;
  finished_at?: string | null;
  last_error?: string | null;
};

export type DeckTreeEnrichmentStatus = {
  status: "idle" | "running" | "pausing" | "paused" | "completed" | "failed";
  tree_key: string;
  batch_size: number;
  total_words: number;
  completed_words: number;
  pending_words: number;
  failed_words: number;
  started_at?: string | null;
  finished_at?: string | null;
  last_error?: string | null;
};

export type SkillState = {
  id?: string;
  skill: SkillName;
  score: number;
  review_count?: number;
  linked_review_count?: number;
  retrieval_count?: number;
  mistake_count?: number;
  lapse_count?: number;
  consecutive_successes?: number;
  last_result?: string | null;
  last_interval_days?: number | null;
  next_practice_focus?: string | null;
  last_reviewed_at?: string | null;
  next_review_at?: string | null;
};

export type Mistake = {
  id: string;
  skill: SkillName;
  task_type: string;
  user_answer?: string;
  correct_answer?: string;
  mistake_type: string;
  created_at: string;
};

export type ExampleSourceType = "ai" | "video" | "exam" | "article";
export type ExampleSource = { source_type: ExampleSourceType; source_id?: string | null };

export type ItemExample = {
  id: string;
  item_id: string;
  sentence: string;
  translation?: string | null;
  source_type?: ExampleSourceType;
  source_id?: string | null;
  source_article_id?: string | null;
  source_url?: string | null;
  created_at?: string;
};

export type ItemSense = {
  id: string;
  item_id: string;
  meaning_zh: string;
  part_of_speech?: string | null;
  source_article_id?: string | null;
  source_sentence?: string | null;
  is_primary?: number;
  created_at?: string;
};

export type VideoContext = {
  video_id: string;
  video_title: string;
  sentence: string;
  start_seconds: number;
  replay_available: boolean;
};

export type Item = {
  input_text?: string;
  inflection_checked?: boolean;
  inflection_forms?: Array<{ text: string; sentence: string; meaning_zh: string }>;
  inflection_review?: { id: string; form: string; sentence: string; candidates: string[]; reason: string } | null;
  id: string;
  is_extra?: boolean;
  text: string;
  item_type: string;
  meaning_zh: string;
  phonetic?: string;
  phonetic_parts?: Array<{ syllable: string; phonetic: string }>;
  example_sentence?: string;
  example_translation?: string;
  example_source_type?: ExampleSourceType;
  example_source_id?: string | null;
  priority: string;
  primary_skill?: SkillName;
  practice_skills?: SkillName[];
  planned_skills?: SkillName[];
  extra_skills?: SkillName[];
  new_skills?: SkillName[];
  unlocked_practice_skills?: SkillName[];
  practiced_today?: boolean;
  status: string;
  source_type?: string;
  started_at?: string | null;
  needs_definition?: boolean;
  note?: string;
  skills: Partial<Record<SkillName, number>>;
  skill_states?: Array<SkillState>;
  next_review_at?: string;
  mistake_count?: number;
  mistakes?: Array<Mistake>;
  senses?: Array<ItemSense>;
  examples?: Array<ItemExample>;
  video_contexts?: Array<VideoContext>;
  word_book?: WordBookMatch | null;
};

export type PracticeTask = {
  id: string;
  item_id: string;
  item_text?: string;
  word_card_item?: Item;
  skill: SkillName;
  task_type: "reading_choice" | "listening_choice" | "spelling_input" | "speaking_self_check" | "usage_self_check";
  prompt: string;
  correct_answer: string;
  item_meaning_zh?: string;
  example_sentence?: string | null;
  example_translation?: string | null;
  options?: string[];
  source_article_id?: string | null;
  source_audio_url?: string | null;
  source_sentence?: string | null;
  source_translation?: string | null;
  source_start_ratio?: number | null;
  source_end_ratio?: number | null;
  word_book?: WordBookMatch | null;
};

export type CourseTask = {
  id: string;
  course_id: string;
  lesson_id: string;
  course_title: string;
  title: string;
  study_date: string;
  completed_at: string | null;
  card_count: number;
  completed_card_count: number;
};

export type TodayCourseTasks = {
  tasks: CourseTask[];
  completed: number;
  total: number;
  study_date: string;
  pending_card_count: number;
  lesson_card_counts: Record<string, Record<string, number>>;
  completed_card_count: number;
  total_card_count: number;
};

export type CoursePracticeCard = {
  id: string;
  card_id: string;
  course_id: string;
  course_title: string;
  lesson_id: string;
  prompt: string;
  options: string[];
  title: string;
  study_hint: string;
  is_new: boolean;
};

export type OfflineCoursePracticeCard = CoursePracticeCard & {
  correct_answer: string;
  explanation: string;
  examples: string[];
};

export type CoursePracticeResult = {
  correct: boolean;
  correct_answer: string;
  title: string;
  explanation: string;
  examples: string[];
  progress: TodayCourseTasks;
  offline_saved?: boolean;
};

export type CoursePracticeSession = {
  tasks: CoursePracticeCard[];
  courses: { id: string; title: string; card_count: number }[];
  progress: TodayCourseTasks;
};

export type CoursePracticeSnapshot = {
  session: CoursePracticeSession;
  queue: CoursePracticeCard[];
  total: number;
  completed: number;
  result: CoursePracticeResult | null;
  selected: string;
  activeCourseId?: string;
};

export type Today = {
  course_tasks?: TodayCourseTasks;
  review_count: number;
  learning_count: number;
  internalized_count: number;
  weak_skill: SkillName | null;
  skill_counts: Record<SkillName, number>;
  new_item_count?: number;
  review_item_count?: number;
  overdue_review_count?: number;
  plan_progress?: LearningProgress;
  tasks: PracticeTask[];
};

export type LearningGoal = "core" | "recognize";

export type LearningSettings = {
  daily_new_limit: number;
  daily_review_limit: number;
  selected_book_id: string | null;
  selected_learning_set_ids: string[];
};

export type LearningSet = {
  id: string;
  name: string;
  description?: string | null;
  source_kind: "wordbook" | "deck" | "video" | "personal" | "custom";
  source_id: string;
  item_count: number;
  learned_item_count: number;
  replay_available: boolean;
};

export type LearningSetEntry = {
  text: string;
  item_type: string;
  position: number;
};

export type LearningProgress = {
  queued_items: number;
  started_items: number;
  mastered_items: number;
  overdue_review_count: number;
  today_items: { completed: number; total: number };
  today_prompts: { completed: number; total: number };
};

export type LearningPlan = {
  settings: LearningSettings;
  new_item_count: number;
  review_item_count: number;
  new_items: Item[];
  review_items: Item[];
  new_candidates: Item[];
  waiting_items: Pick<Item, "id" | "text" | "priority" | "needs_definition">[];
  overdue_review_count: number;
  progress: LearningProgress;
};

export type PracticeMode = SkillName | "mixed";

export type PronunciationAudio = {
  audio_url: string;
  phonetic: string | null;
  accent: string;
  source_url: string | null;
  license_name: string | null;
  license_url: string | null;
  speaker?: string | null;
  saved?: boolean;
};

export type PronunciationLookup = {
  provider: string;
  word: string;
  phonetics: PronunciationAudio[];
  source_urls: string[];
  saved?: boolean;
};

export type PracticeResult = {
  is_correct: boolean;
  self_rating?: string | null;
  feedback: string;
  correct_answer: string;
  score_change: number;
  skill: SkillName;
  new_skill_score: number;
  linked_skill?: SkillName | null;
  linked_score_change?: number;
  new_linked_skill_score?: number | null;
  linked_next_review_at?: string | null;
  item_status: string;
  unit_complete?: boolean;
  unit_result?: "success" | "almost" | "failed" | null;
  review_interval_days?: number;
  next_review_at?: string | null;
  retry_required: boolean;
  retry_task_id?: string | null;
  offline_saved?: boolean;
};

export type Stats = {
  summary: {
    total_items: number;
    core_items: number;
    recognize_items: number;
    learning_items: number;
    recognized_items: number;
    active_items: number;
    internalized_items: number;
    due_today: number;
    pending_tasks: number;
    mistakes_total: number;
    total_results: number;
    accuracy_rate: number;
  };
  status_distribution: Array<{ status: string; count: number }>;
  priority_distribution: Array<{ priority: string; count: number }>;
  skill_stats: Array<{
    skill: SkillName;
    average_score: number;
    average_stability: number;
    review_count: number;
    retrieval_count: number;
    mistake_count: number;
    lapse_count: number;
    due_count: number;
  }>;
  review_load: { due_today: number; due_tomorrow: number; due_week: number; future: number };
  mistakes: {
    by_skill: Array<{ skill: SkillName; count: number }>;
    by_type: Array<{ mistake_type: string; count: number }>;
  };
  weak_items: Array<{
    id: string;
    text: string;
    meaning_zh: string;
    status: string;
    priority: string;
    average_score: number;
    average_stability: number;
    mistake_count: number;
    lapse_count: number;
    next_review_at: string;
    weakest_skill: SkillName | null;
  }>;
  recent_results: Array<{
    text: string;
    skill: SkillName;
    task_type: string;
    is_correct: number;
    score_change: number;
    stability_change: number;
    interval_qualified: number;
    created_at: string;
  }>;
  word_book: WordBook;
  heatmap: Array<{ date: string; count: number; correct: number }>;
  streak: number;
  accuracy_trend: Array<{ date: string; accuracy: number; total: number }>;
  skill_accuracy: Array<{ skill: SkillName; accuracy: number; baseline: number; total: number }>;
  review_load_by_skill: Array<{ skill: SkillName; due_count: number }>;
};

export type StatsActivity = {
  word_book: WordBook;
  learning_set?: {
    id: string;
    name: string;
    total_entries: number;
    matched_items: number;
    mastered_items: number;
    skill_mastery?: CollectionSkillMastery;
    coverage_percent: number;
    mastery_percent: number;
  };
  skill_mastery?: {
    counts: Partial<Record<SkillName, number>>;
    total_items: number;
    threshold: number;
  };
  heatmap: Array<{ date: string; count: number; correct: number }>;
  streak: number;
};

export type AgentChatResponse = {
  reply: string;
  created_items: Item[];
  existing_items: Item[];
  provider: string;
};

export type LookupResult = {
  source: string;
  exists: boolean;
  item: Item | null;
  lookup: {
    text: string;
    item_type: string;
    meaning_zh: string;
    phonetic?: string;
    phonetic_parts?: Array<{ syllable: string; phonetic: string }>;
    part_of_speech?: string;
    example_sentence?: string;
    example_translation?: string;
    priority: string;
  };
};

export type AppSettings = {
  agent: {
    enabled: boolean;
    api_url: string;
    model: string;
    model_options: string[];
    api_key: { configured: boolean; preview: string };
    api_keys: Array<{ configured: boolean; preview: string }>;
  };
  tts: {
    provider: "gemini" | "mimo" | "elevenlabs";
    enabled: boolean;
    base_url: string;
    model: string;
    voice: string;
    api_key: { configured: boolean; preview: string };
  };
  practice: {
    mixed_skills: SkillName[];
    item_scope: "all" | "cet4_6_only";
    progressive_enabled: boolean;
    cross_skill_scoring_enabled: boolean;
    unlock_rules: UnlockRule[];
  };
};

export type UnlockRule = {
  id: string;
  from_skill: SkillName;
  target_skill: SkillName;
  min_score: number;
};

export type DeckColor = "teal" | "gold" | "coral" | "blue";

export type Deck = {
  id: string;
  name: string;
  description?: string | null;
  color: DeckColor;
  source_type: "wordbook" | "manual" | "agent";
  is_system: boolean;
  entry_count: number;
  learning_item_count: number;
  word_book_entry_count?: number;
};

export type DeckPreview = {
  deck_ids: string[];
  operators?: Array<"union" | "intersection">;
  entry_count: number;
  learning_item_count: number;
  mastered_item_count: number;
  ready_count: number;
  samples: string[];
};

export type DeckTree =
  | { id: string; kind: "deck"; deck_id: string; deck?: Deck }
  | { id: string; kind: "group"; operator: "union" | "intersection"; children: DeckTree[] };

export type View =
  | { name: "coursePractice"; courseId?: string }
  | { name: "dashboard" }
  | { name: "learning" }
  | { name: "agent" }
  | { name: "settings" }
  | { name: "stats" }
  | { name: "wordbook"; bookId?: string }
  | { name: "decks" }
  | { name: "courses" }
  | { name: "courseLessons"; courseId: string }
  | { name: "courseLesson"; courseId: string; lessonId: string }
  | { name: "videos"; clipId?: string; startAt?: number }
  | { name: "reading" }
  | { name: "readingArticle"; id: string }
  | { name: "exams"; paperId?: string; sourceRequestKey?: number }
  | { name: "notes" }
  | { name: "semanticDemo" }
  | { name: "new" }
  | { name: "items" }
  | { name: "detail"; id: string }
  | { name: "practice"; tasks?: PracticeTask[]; itemId?: string };

export type ExamQuestionType = "single_choice" | "shared_choice" | "short_answer" | "short_text" | "long_text";
export type ExamStatus = "queued" | "converting" | "extracting" | "validating" | "needs_review" | "needs_audio" | "ready" | "failed";
export type ExamCategory = "cet4" | "cet6" | "kaoyan" | "ielts" | "other";
export type ExamCompletionStatus = "not_started" | "in_progress" | "completed";
export type ExamAudioStatus = "not_required" | "pending" | "syncing" | "ready" | "failed";

export type ExamOption = { key: string; text: string };

export type ExamQuestion = {
  id: string;
  number: number;
  question_type: ExamQuestionType;
  prompt: string;
  options: ExamOption[];
  correct_answer?: string | null;
  answer_source?: "none" | "uploaded" | "manual" | string | null;
  reference_answer?: string | null;
  points?: number | null;
  source_page?: number | null;
  source_bbox?: number[] | null;
  confidence: number;
  issue_codes: string[];
  section_id?: string | null;
  content_block_id?: string | null;
  option_group_id?: string | null;
};

export type ExamSection = {
  id: string;
  paper_id: string;
  title: string;
  instructions?: string | null;
  position: number;
  source_page?: number | null;
};

export type ExamAudioSegment = {
  key: string;
  label: string;
  section?: "A" | "B" | "C" | string | null;
  start_ms: number;
  end_ms: number;
  question_start?: number | null;
  question_end?: number | null;
};

export type ExamAudioTranscript = {
  piece_key: string;
  english: string[];
  chinese: string[];
};

export type ExamAudioAsset = {
  id: string;
  paper_id: string;
  section_id?: string | null;
  status: "pending" | "downloading" | "ready" | "failed";
  source_url?: string | null;
  source_page_url?: string | null;
  audio_url: string;
  original_name: string;
  mime_type: string;
  format: string;
  duration_ms: number;
  file_size: number;
  segments: ExamAudioSegment[];
  transcript: ExamAudioTranscript[];
  error?: string | null;
};

export type ExamContentBlock = {
  id: string;
  section_id?: string | null;
  block_type: string;
  title?: string | null;
  content: string;
  image_path?: string | null;
  image_url?: string | null;
  source_page?: number | null;
  source_bbox?: number[] | null;
  position: number;
};

export type ExamAnnotationColor = "yellow" | "teal" | "coral" | "blue" | "purple";

export type ExamAnnotation = {
  id: string;
  paper_id: string;
  user_id?: string | null;
  section_id?: string | null;
  content_block_id: string;
  question_id?: string | null;
  start_offset: number;
  end_offset: number;
  selected_text: string;
  color: ExamAnnotationColor;
  created_at: string;
  updated_at: string;
};

export type ExamJob = {
  id: string;
  paper_id: string;
  kind: string;
  status: "queued" | "running" | "completed" | "failed";
  stage?: string | null;
  progress: number;
  error?: string | null;
};

export type ExamAttempt = {
  id: string;
  paper_id: string;
  user_id?: string | null;
  mode: "practice" | "mock";
  status: "in_progress" | "submitted";
  duration_seconds?: number | null;
  started_at: string;
  submitted_at?: string | null;
  score?: number | null;
  correct_count: number;
  graded_count: number;
  unanswered_count: number;
  audio_plays?: Array<{ audio_asset_id: string; scope_key: string; played_at?: string | null }>;
  answers: Array<{
    id: string;
    question_id: string;
    answer: string;
    is_correct?: number | null;
    feedback?: string | null;
    submitted_at?: string | null;
  }>;
};

export type ExamPaperSummary = {
  id: string;
  user_id?: string | null;
  title: string;
  original_name: string;
  status: ExamStatus;
  total_questions: number;
  total_pages: number;
  answer_key_status: "missing" | "processing" | "ready" | "partial" | "invalid" | "failed";
  exam_category?: ExamCategory | null;
  exam_year?: number | null;
  exam_variant?: string | null;
  is_learning?: boolean;
  completion_status?: ExamCompletionStatus | null;
  completed_at?: string | null;
  question_count: number;
  latest_job?: ExamJob | null;
  latest_attempt?: Partial<ExamAttempt> | null;
  audio_status?: ExamAudioStatus;
  audio_required?: boolean;
  audio_required_count?: number;
  audio_ready_count?: number;
  vocab_progress?: {
    total_words: number;
    learned_words: number;
    mastered_words: number;
    reading_mastered_words?: number;
    fully_mastered_words?: number;
    kaoyan_words: number;
    learned_percent: number;
    mastered_percent: number;
    reading_mastered_percent?: number;
    fully_mastered_percent?: number;
    kaoyan_percent: number;
    coverage_book_id?: string;
    coverage_label?: string;
    coverage_words?: number;
    coverage_percent?: number;
  };
  last_error?: string | null;
  created_at: string;
};

export type ExamPaper = ExamPaperSummary & {
  original_url: string;
  sections: ExamSection[];
  blocks: ExamContentBlock[];
  option_groups: Array<{ id: string; label?: string | null; options: ExamOption[]; source_page?: number | null }>;
  questions: ExamQuestion[];
  jobs: ExamJob[];
  issues: Array<{ code: string; question_number?: number; message: string }>;
  audio_assets: ExamAudioAsset[];
};

export type ReadingSegment = {
  kind: "word" | "phrase" | "space" | "punct";
  text: string;
  lemma?: string;
  state?: "known" | "learning" | "unfamiliar" | "unknown" | "ignored";
  item_id?: string | null;
  meaning_zh?: string | null;
  context_meaning_zh?: string | null;
  reading_score?: number;
};

export type ReadingArticle = {
  id: string;
  title: string;
  content?: string;
  source_type: string;
  source_url?: string | null;
  source_name?: string | null;
  audio_url?: string | null;
  audio_mime?: string | null;
  audio_name?: string | null;
  transcription?: ReadingTranscriptionJob | null;
  transcription_status?: "queued" | "running" | "completed" | "failed" | "idle" | null;
  word_count: number;
  unique_word_count: number;
  known_percent: number;
  difficulty: string;
  status: string;
  created_at: string;
  analysis?: {
    paragraphs: Array<{ id: string; sentences: Array<{ id: string; text: string; translation?: string | null; word_count: number; segments: ReadingSegment[] }> }>;
    metrics: { word_count: number; unique_word_count: number; known_percent: number; difficulty: string; long_sentence_count: number };
  };
  events?: Array<{ id: string; event_type: string; lemma: string; sentence?: string; created_at: string }>;
  enrichment?: { updated_words: number; translated_sentences: number; saved_examples: number; provider: string; remaining_words: number };
};

export type ReadingTranscriptionJob = {
  article_id: string;
  status: "queued" | "running" | "completed" | "failed" | "idle";
  provider?: string | null;
  model?: string | null;
  original_name?: string | null;
  error?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
};

export type ReadingEnrichmentJob = {
  article_id: string;
  status: "idle" | "running" | "completed" | "failed";
  include_examples: boolean;
  total: number;
  completed: number;
  updated_words: number;
  translated_sentences: number;
  saved_examples: number;
  failed_count: number;
  current_word: string | null;
  provider: string | null;
  last_error: string | null;
  started_at: string | null;
  finished_at: string | null;
};
