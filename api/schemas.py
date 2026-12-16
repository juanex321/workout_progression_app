from pydantic import BaseModel
from typing import Literal, Optional


# --- Request models ---

class SaveSetsRequest(BaseModel):
    session_id: int
    workout_exercise_id: int
    rows: list[dict]
    # Sets above this number are deleted (the user lowered the set count).
    set_count: Optional[int] = None


class FeedbackRequest(BaseModel):
    session_id: int
    muscle_group: str
    soreness: int
    pump: int
    workload: int


class SorenessRequest(BaseModel):
    session_id: int
    muscle_group: str
    soreness: int
    # Only used with "Healed a while ago": days until the soreness cleared.
    recovery_days: Optional[int] = None


class DraftSetRow(BaseModel):
    set_number: int
    weight: float
    reps: int


class SaveDraftRequest(BaseModel):
    session_id: int
    workout_exercise_id: int
    rows: list[DraftSetRow]


# --- Response models ---

class SetData(BaseModel):
    set_number: int
    weight: Optional[float] = None
    reps: Optional[int] = None
    logged: bool = False


class RecommendedSet(BaseModel):
    set_number: int
    weight: float
    reps: int
    done: bool = False


class LastSessionSet(BaseModel):
    set_number: int
    reps: int


class LastSessionSummary(BaseModel):
    last_weight: float
    avg_reps: int
    first_set_reps: int
    set_count: int
    sets: list[LastSessionSet]


class WeightRecommendation(BaseModel):
    level: Literal["standard", "strong"]
    message: str
    context_note: Optional[str] = None


class ExerciseData(BaseModel):
    we_id: int
    name: str
    muscle_group: Optional[str] = None
    order_idx: int
    existing_sets: list[SetData]
    recommendations: list[RecommendedSet]
    is_finisher: bool
    target_sets: int
    min_sets: int
    max_sets: Optional[int] = None
    target_reps: int
    last_session_summary: Optional[LastSessionSummary] = None
    weight_recommendation: Optional[WeightRecommendation] = None
    draft: Optional[list[DraftSetRow]] = None


class MuscleGroupData(BaseModel):
    exercises: list[ExerciseData]
    feedback_summary: str
    feedback_exists: bool
    feedback_values: Optional[dict] = None
    soreness_value: Optional[int] = None
    recovery_days: Optional[int] = None
    days_since_last_trained: Optional[int] = None


class SessionResponse(BaseModel):
    session_id: int
    session_number: int
    rotation_index: int
    completed: int
    workout_id: int


class WorkoutDataResponse(BaseModel):
    session_id: int
    session_number: int
    completed: int
    rotation_index: int
    muscle_groups: dict[str, MuscleGroupData]


