from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator


class AuthRequest(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=8, max_length=128)


class SyncRefreshRequest(BaseModel):
    refresh_token: str = Field(min_length=20, max_length=4096)


class SyncChange(BaseModel):
    entity_type: str = Field(min_length=1, max_length=80)
    entity_id: str = Field(min_length=1, max_length=120)
    operation: Literal["upsert", "delete"]
    payload: dict = Field(default_factory=dict)
    updated_at: str


class SyncPush(BaseModel):
    changes: list[SyncChange] = Field(default_factory=list, max_length=500)
    cursor: str | None = None

SKILLS = ("reading", "listening", "spelling", "speaking", "usage")

Skill = Literal["reading", "listening", "spelling", "speaking", "usage"]
PracticeItemScope = Literal["all", "cet4_6_only"]
ExampleSourceType = Literal["ai", "video", "exam", "article"]


class ItemCreate(BaseModel):
    text: str
    item_type: Literal["word", "phrase", "collocation", "sentence_pattern"]
    meaning_zh: str
    phonetic: str | None = None
    phonetic_parts: list[dict[str, str]] | None = None
    example_sentence: str | None = None
    example_translation: str | None = None
    example_source_type: ExampleSourceType = "ai"
    example_source_id: str | None = Field(default=None, max_length=120)
    priority: Literal["core", "recognize", "skip"] = "core"
    primary_skill: Skill | None = None
    practice_skills: list[Skill] | None = Field(default=None, min_length=1, max_length=5)
    note: str | None = None

    @model_validator(mode="after")
    def validate_practice_focus(self):
        if self.practice_skills is not None:
            self.practice_skills = list(dict.fromkeys(self.practice_skills))
            if self.primary_skill and self.primary_skill not in self.practice_skills:
                raise ValueError("主练形式必须包含在已选练习形式中")
        return self


class BatchLearningItem(BaseModel):
    text: str = Field(min_length=1, max_length=255)
    item_type: Literal["word", "phrase", "collocation", "sentence_pattern"] = "word"
    meaning_zh: str | None = Field(default=None, max_length=1000)
    phonetic: str | None = None
    phonetic_parts: list[dict[str, str]] | None = None
    example_sentence: str | None = None
    example_translation: str | None = None
    goal: Literal["core", "recognize"] | None = None
    note: str | None = None

    @field_validator("text")
    @classmethod
    def strip_text(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("学习条目不能为空")
        return value


class LearningBatchInput(BaseModel):
    items: list[BatchLearningItem] = Field(min_length=1, max_length=500)
    goal: Literal["core", "recognize"] = "core"
    source: Literal["manual", "external"] = "manual"


class LearningSetEntryInput(BaseModel):
    text: str = Field(min_length=1, max_length=255)
    item_type: Literal["word", "phrase", "collocation", "sentence_pattern"] = "word"
    meaning_zh: str | None = Field(default=None, max_length=1000)
    example_sentence: str | None = Field(default=None, max_length=2000)
    example_translation: str | None = Field(default=None, max_length=2000)


class LearningSetCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=500)
    entries: list[LearningSetEntryInput] = Field(default_factory=list, max_length=5000)


class LearningSetOrderUpdate(BaseModel):
    ordered_terms: list[str] = Field(default_factory=list, max_length=5000)


class VideoLearningImportEntry(BaseModel):
    text: str = Field(min_length=1, max_length=255)
    item_type: Literal["word", "phrase", "collocation", "sentence_pattern"] = "word"
    meaning_zh: str | None = Field(default=None, max_length=1000)
    phonetic: str | None = None
    phonetic_parts: list[dict[str, str]] | None = None
    sentence: str = Field(min_length=1, max_length=2000)
    example_translation: str | None = Field(default=None, max_length=2000)
    start_seconds: float = Field(ge=0)

    @field_validator("text", "sentence")
    @classmethod
    def strip_video_text(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("字幕学习项不能为空")
        return value


class VideoLearningImport(BaseModel):
    video_id: str = Field(min_length=1, max_length=120)
    title: str = Field(min_length=1, max_length=200)
    items: list[VideoLearningImportEntry] = Field(min_length=1, max_length=5000)


class LearningSettingsUpdate(BaseModel):
    daily_new_limit: int | None = Field(default=None, ge=0, le=200)
    daily_review_limit: int | None = Field(default=None, ge=0, le=500)
    selected_book_id: str | None = None
    selected_learning_set_ids: list[str] | None = Field(default=None, min_length=0, max_length=50)

    @field_validator("selected_learning_set_ids")
    @classmethod
    def unique_learning_set_ids(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        return list(dict.fromkeys(value))


class LearningPlanSelection(BaseModel):
    new_item_ids: list[str] | None = Field(default=None, min_length=0, max_length=500)
    book_id: str | None = None
    selected_learning_set_ids: list[str] | None = Field(default=None, min_length=0, max_length=50)


class ItemTermMatches(BaseModel):
    terms: list[str] = Field(default_factory=list, max_length=500)


class InflectionChoice(BaseModel):
    decision_id: str | None = None
    base_text: str | None = Field(default=None, min_length=1, max_length=100)
    keep_separate: bool = False
    retry: bool = False

    @model_validator(mode="after")
    def validate_choice(self):
        if self.base_text and self.keep_separate:
            raise ValueError("请选择归并或保留独立学习项")
        if (self.base_text or self.keep_separate) and not self.decision_id:
            raise ValueError("请先获取待确认的词形")
        return self


class ItemUpdate(BaseModel):
    text: str | None = None
    item_type: Literal["word", "phrase", "collocation", "sentence_pattern"] | None = None
    meaning_zh: str | None = None
    phonetic: str | None = None
    phonetic_parts: list[dict[str, str]] | None = None
    example_sentence: str | None = None
    example_translation: str | None = None
    example_source_type: ExampleSourceType | None = None
    example_source_id: str | None = Field(default=None, max_length=120)
    priority: Literal["core", "recognize", "skip"] | None = None
    primary_skill: Skill | None = None
    practice_skills: list[Skill] | None = Field(default=None, min_length=1, max_length=5)
    note: str | None = None

    @model_validator(mode="after")
    def validate_practice_focus(self):
        if self.practice_skills is not None:
            self.practice_skills = list(dict.fromkeys(self.practice_skills))
            if self.primary_skill and self.primary_skill not in self.practice_skills:
                raise ValueError("主练形式必须包含在已选练习形式中")
        return self


class SubmitPractice(BaseModel):
    user_answer: str | None = None
    self_rating: Literal["success", "almost", "failed"] | None = None


class AgentChatRequest(BaseModel):
    message: str


class LookupRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=255)
    force_ai: bool = False


class WordBookSettings(BaseModel):
    daily_new_goal: int = Field(default=10, ge=1, le=200)
    book_id: str | None = None


class WordBookRandomAdd(BaseModel):
    count: int = Field(default=10, ge=1, le=200)
    book_id: str | None = None


class WordBookBoost(BaseModel):
    item_ids: list[str] = Field(default_factory=list, max_length=300)
    entry_texts: list[str] = Field(default_factory=list, max_length=300)
    skills: list[Skill] = Field(min_length=1, max_length=5)
    book_id: str | None = None


class WordBookRecognize(BaseModel):
    entry_texts: list[str] = Field(default_factory=list, max_length=5000)
    not_known_texts: list[str] = Field(default_factory=list, max_length=5000)
    book_id: str | None = None


class WordBookQuickReviewRestore(BaseModel):
    entry_texts: list[str] = Field(min_length=1, max_length=5000)
    book_id: str | None = None


class WordBookEnrichRequest(BaseModel):
    batch_size: int = Field(default=20, ge=1, le=100)
    book_id: str | None = None


class DeckEntryInput(BaseModel):
    text: str = Field(min_length=1, max_length=255)
    meaning_zh: str | None = Field(default=None, max_length=1000)
    item_type: Literal["word", "phrase", "collocation", "sentence_pattern"] | None = None


class DeckCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=240)
    color: Literal["teal", "gold", "coral", "blue"] = "teal"
    entries: list[DeckEntryInput] = Field(default_factory=list, max_length=500)


class DeckStudyRequest(BaseModel):
    deck_ids: list[str] = Field(min_length=1, max_length=12)
    mode: Literal["union", "intersection"] = "union"

    @field_validator("deck_ids")
    @classmethod
    def unique_deck_ids(cls, value: list[str]) -> list[str]:
        return list(dict.fromkeys(value))


class DeckPathRequest(BaseModel):
    deck_ids: list[str] = Field(min_length=1, max_length=12)
    operators: list[Literal["union", "intersection"]] = Field(default_factory=list)

    @field_validator("deck_ids")
    @classmethod
    def unique_path_deck_ids(cls, value: list[str]) -> list[str]:
        return list(dict.fromkeys(value))

    @field_validator("operators")
    @classmethod
    def valid_path_operators(cls, value: list[str], info) -> list[str]:
        deck_ids = info.data.get("deck_ids") or []
        if len(value) != max(0, len(deck_ids) - 1):
            raise ValueError("每两个相邻卡组之间都需要一个组合规则")
        return value


class DeckTreeNode(BaseModel):
    id: str = Field(min_length=1, max_length=100)
    kind: Literal["deck", "group"]
    deck_id: str | None = None
    operator: Literal["union", "intersection"] | None = None
    children: list["DeckTreeNode"] = Field(default_factory=list, max_length=12)


class DeckTreeRequest(BaseModel):
    tree: DeckTreeNode


class DeckTreeRandomAddRequest(BaseModel):
    tree: DeckTreeNode
    count: int = Field(default=10, ge=1, le=200)


class DeckTreeEnrichRequest(BaseModel):
    tree: DeckTreeNode
    batch_size: int = Field(default=20, ge=1, le=100)


class DeckTreeRecognizeRequest(BaseModel):
    tree: DeckTreeNode
    entry_texts: list[str] = Field(min_length=1, max_length=5000)
    target_score: Literal[30, 60, 90] = 60


class DeckTreeReviewRequest(BaseModel):
    tree: DeckTreeNode
    limit: int = Field(default=10, ge=1, le=10)
    target_score: Literal[30, 60, 90] = 60
    exclude_texts: list[str] = Field(default_factory=list, max_length=5000)


class DeckTreeReviewUndoAction(BaseModel):
    text: str = Field(min_length=1, max_length=255)
    item_id: str = Field(min_length=1, max_length=120)
    created: bool = False
    previous_priority: Literal["core", "recognize", "skip"] | None = None
    previous_reading_score: int = Field(default=0, ge=0, le=100)


class DeckTreeReviewUndoRequest(BaseModel):
    tree: DeckTreeNode
    action: DeckTreeReviewUndoAction


DeckTreeNode.model_rebuild()


class ProviderSettingsUpdate(BaseModel):
    enabled: bool
    provider: str | None = None
    api_key: str | None = None
    api_keys: list[str] | None = None
    api_url: str | None = None
    base_url: str | None = None
    model: str | None = None
    voice: str | None = None


class TTSPreviewRequest(BaseModel):
    text: str = Field(min_length=1, max_length=1024)


class UnlockRule(BaseModel):
    id: str
    from_skill: Skill
    target_skill: Skill
    min_score: int = Field(default=60, ge=0, le=100)

    @field_validator("target_skill")
    @classmethod
    def target_must_differ_from_source(cls, value: Skill, info):
        if info.data.get("from_skill") == value:
            raise ValueError("前置能力和目标能力不能相同")
        return value


class PracticeSettingsUpdate(BaseModel):
    mixed_skills: list[Skill] = Field(default_factory=lambda: list(SKILLS))
    item_scope: PracticeItemScope = "all"
    progressive_enabled: bool = False
    cross_skill_scoring_enabled: bool = True
    # Kept for compatibility with older clients; the flow editor is the source of truth.
    spelling_reading_min: int = Field(default=60, ge=0, le=100)
    listening_speaking_min: int = Field(default=60, ge=0, le=100)
    speaking_reading_min: int = Field(default=60, ge=0, le=100)
    unlock_rules: list[UnlockRule] = Field(default_factory=list)

    @field_validator("mixed_skills")
    @classmethod
    def require_at_least_one_skill(cls, value: list[Skill]) -> list[Skill]:
        deduped = list(dict.fromkeys(value))
        if not deduped:
            raise ValueError("混合练习至少需要保留一个能力维度")
        return deduped


class AppSettingsUpdate(BaseModel):
    agent: ProviderSettingsUpdate
    tts: ProviderSettingsUpdate
    practice: PracticeSettingsUpdate = Field(default_factory=PracticeSettingsUpdate)


class ReadingArticleCreate(BaseModel):
    title: str | None = Field(default=None, max_length=240)
    content: str = Field(min_length=20, max_length=200_000)
    source_type: Literal["paste", "file"] = "paste"
    source_name: str | None = Field(default=None, max_length=240)


class ReadingUrlImport(BaseModel):
    url: str = Field(min_length=8, max_length=2000)


class ReadingEventCreate(BaseModel):
    token: str = Field(min_length=1, max_length=255)
    lemma: str = Field(min_length=1, max_length=255)
    sentence: str | None = Field(default=None, max_length=3000)
    event_type: Literal[
        "lookup", "known", "unknown_sense", "unknown_word", "save_sense", "save_example"
    ]
    meaning_zh: str | None = Field(default=None, max_length=1000)
    translation: str | None = Field(default=None, max_length=3000)


class ReadingContextLookupRequest(BaseModel):
    token: str = Field(min_length=1, max_length=255)
    lemma: str = Field(min_length=1, max_length=255)
    sentence: str = Field(min_length=5, max_length=3000)


class ReadingExplainRequest(BaseModel):
    sentence: str = Field(min_length=5, max_length=3000)


class ReadingEnrichRequest(BaseModel):
    include_examples: bool = False


ExamQuestionType = Literal["single_choice", "shared_choice", "short_answer", "short_text", "long_text"]


class ExamQuestionPatch(BaseModel):
    prompt: str | None = Field(default=None, max_length=20_000)
    question_type: ExamQuestionType | None = None
    options: list[dict[str, str]] | None = Field(default=None, max_length=10)
    correct_answer: str | None = Field(default=None, max_length=20)
    reference_answer: str | None = Field(default=None, max_length=20_000)
    points: float | None = Field(default=None, ge=0, le=100)
    issue_codes: list[str] | None = Field(default=None, max_length=20)


class ExamCompletionPatch(BaseModel):
    completed: bool


class ExamLearningPatch(BaseModel):
    started: bool


class ExamAttemptCreate(BaseModel):
    mode: Literal["practice", "mock"] = "practice"
    duration_seconds: int | None = Field(default=10_800, ge=60, le=86_400)
    fresh: bool = False


class ExamAnswerUpdate(BaseModel):
    answer: str = Field(default="", max_length=100_000)


class ExamAudioPlayRequest(BaseModel):
    scope_key: str = Field(min_length=1, max_length=80)


class ExamAnnotationCreate(BaseModel):
    content_block_id: str = Field(min_length=1, max_length=120)
    section_id: str | None = Field(default=None, max_length=120)
    question_id: str | None = Field(default=None, max_length=120)
    start_offset: int = Field(ge=0)
    end_offset: int = Field(gt=0)
    selected_text: str = Field(min_length=1, max_length=10_000)
    color: Literal["yellow", "teal", "coral", "blue", "purple"] = "yellow"


class ExamAnnotationPatch(BaseModel):
    question_id: str | None = Field(default=None, max_length=120)
    color: Literal["yellow", "teal", "coral", "blue", "purple"] | None = None
