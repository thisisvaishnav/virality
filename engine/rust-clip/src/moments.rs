use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::LazyLock;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cue {
    pub start_sec: f64,
    pub end_sec: f64,
    pub text: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub cues: Vec<Cue>,
    pub timeframe_start_sec: f64,
    pub timeframe_end_sec: f64,
    pub duration_min_sec: f64,
    pub duration_max_sec: f64,
    pub first_cue_may_start_sentence: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub start_sec: f64,
    pub end_sec: f64,
    pub suggested_start_sec: Option<f64>,
    pub suggested_end_sec: Option<f64>,
    pub auto_fixed: bool,
    pub fix_confidence: &'static str,
    pub fix_note: Option<&'static str>,
    pub summary: String,
    pub one_line_reason: &'static str,
    pub weak_trait_warning: Option<&'static str>,
    pub overall_score: i32,
    pub strength_label: &'static str,
    pub hook_score: i32,
    pub retention_score: i32,
    pub emotion_score: i32,
    pub clarity_score: i32,
    pub trend_score: i32,
    pub is_weaker_candidate: bool,
    pub transcript_excerpt: String,
}

macro_rules! pattern {
    ($name:ident, $value:expr, $ignore_case:expr) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| {
            // ECMAScript uses ASCII word boundaries and digits. Keep explicit
            // punctuation and whitespace Unicode, and scope ASCII constructs.
            let pattern = $value
                .replace(r"\b", r"(?-u:\b)")
                .replace(r"\w", r"(?-u:\w)")
                .replace(r"\d", r"(?-u:\d)");
            RegexBuilder::new(&pattern)
                .case_insensitive($ignore_case)
                .build()
                .expect("the static JS-equivalent pattern compiles")
        });
    };
}

pattern!(TERMINAL, r#"[.!?。！？।]["'”’»」』）)\]]*$"#, false);
pattern!(
    ABBREVIATION,
    r"(?:\b(?:mr|mrs|ms|dr|prof|vs|etc|e\.g|i\.e)|\b[A-Z])\.$",
    true
);
pattern!(
    DEPENDENT_OPENING,
    r"^(?:okay[, ]|(?:yeah|well|right)[, ]+(?:and|we also|you know)\b|but\s+(?:we|they|it)\b|and\s+(?:so|also|then)\b|so\s+(?:that brings|what we|what with|when we|yeah)\b|(?:this|that|they|it|he|she)\s+(?:was|were|is|are|does|do|did|works?|had|would|could|will|said|likes?|wants?)\b|like in (?:this|the) video\b)",
    true
);
pattern!(
    CONVERSATIONAL_SETUP,
    r"^(?:[-–—>]+\s*)?(?:(?:so|and|now)\s+)?(?:let['’]s (?:first )?(?:talk|move)|before we (?:get|go)|can you (?:tell|explain)|tell me (?:briefly|a little))\b",
    true
);
pattern!(
    HOUSEKEEPING,
    r"\b(?:thanks? for (?:joining|watching|having)|(?:next|another) question|on social media|found your way|back in (?:high school|college)|always been an avid)\b",
    true
);
pattern!(
    OBSTACLE,
    r"\b(?:can(?:not|['’]t)|couldn['’]t|didn['’]t work|not possible|the problem|the constraint|there(?: is|['’]s) no|without)\b",
    true
);
pattern!(
    RESPONSE,
    r"\b(?:instead(?: of)?|switch(?:ed)? to|replac(?:e|ed|ing) .+? with|substitut\w*|so (?:we|they|you|I) (?:(?:had|need(?:ed)?) to )?(?:did|use[d]?|built|chose|chang\w+|swap\w+|start\w+)|the solution was)\b",
    true
);
pattern!(
    POSTPONED_RESOLUTION,
    r"\b(?:had|need(?:ed)?) to (?:compensate|adapt|change|adjust|do something)(?: for that)?[.!]$",
    true
);
pattern!(
    DETAIL,
    r"\b(?:because|which means|for example|the result was|that (?:cut|saved|reduced)|otherwise)\b",
    true
);
pattern!(
    MEASURED,
    r"\b\d+(?:\.\d+)?\s*(?:%|ms\b|seconds?\b|minutes?\b|watts?\b|kilograms?\b|pounds?\b|times\b)",
    true
);
pattern!(
    ANALOGY,
    r"\b(?:like (?:riding|running|driving|trying) |similar to |imagine )",
    true
);
pattern!(
    CONTINUATION,
    r"^(?:[-–—]\s*)?(?:so (?:that brings|what we did)|and also|the next (?:step|question)|let['’]s move on)\b",
    true
);
pattern!(
    UNFINISHED_ANSWER,
    r"^(?:[-–—]\s*)?(?:(?:well|okay|so)[, ]+)*(?:yes|no|sure|absolutely|exactly)[, .!]*$",
    true
);
pattern!(QUESTION, r#"[?？]["'”’]*$"#, false);
pattern!(LEAD_DASH, r"^[-–—]+\s*", false);
pattern!(
    CURIOSITY,
    r"\b(secret|nobody|never|truth|hidden|actually|wait|why|how|what if|stop|mistake|before you)\b",
    true
);
pattern!(
    EMOTION,
    r"\b(insane|crazy|shocking|lost|destroyed|love|hate|wild|huge|worst|best|amazing|terrifying|whoa)\b",
    true
);
pattern!(
    CLARITY,
    r"\b(step|steps|first|second|third|three|five|framework|rule|system|exact|here is|how to)\b",
    true
);
pattern!(NUMBER, r"\b\d+\b", false);
pattern!(
    TREND,
    r"\b(youtube|shorts|viral|hook|retention|algorithm|ai|creator|growth|money|client|views)\b",
    true
);

const EPSILON: f64 = 1e-6;
const MAX_CANDIDATES: usize = 20;

fn space(c: char) -> bool {
    matches!(c, '\u{0009}'..='\u{000d}' | '\u{0020}' | '\u{00a0}' | '\u{1680}' |
        '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' |
        '\u{3000}' | '\u{feff}')
}

fn words(s: &str) -> impl Iterator<Item = &str> {
    s.split(space).filter(|part| !part.is_empty())
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn summary(s: &str) -> String {
    let mut remaining = 180;
    s.chars()
        .take_while(|ch| {
            if remaining < ch.len_utf16() {
                return false;
            }
            remaining -= ch.len_utf16();
            true
        })
        .collect()
}

fn prepend_score(text: &str, lead: &str) -> (i32, [i32; 5]) {
    let word_count = words(text).count();
    let lead_len = utf16_len(lead);
    let curiosity = 62
        + 12 * (CURIOSITY.is_match(text) as i32 + text.contains('?') as i32)
        + 8 * (CURIOSITY.is_match(lead) as i32 + lead.contains('?') as i32);
    let emotion = 60 + 13 * (EMOTION.is_match(text) as i32 + text.contains('!') as i32);
    let word_bonus = 10 * (18..=95).contains(&word_count) as i32;
    let clarity =
        64 + 12 * (CLARITY.is_match(text) as i32 + NUMBER.is_match(text) as i32) + word_bonus;
    let retention = 65
        + word_bonus
        + 10 * (20..=120).contains(&lead_len) as i32
        + 6 * text.ends_with(['.', '!', '?']) as i32;
    let trend = 62 + 14 * TREND.is_match(text) as i32;
    let subscores = [curiosity, retention, emotion, clarity, trend].map(|x| x.clamp(35, 99));
    let [c, r, e, p, t] = subscores;
    let overall = (f64::from(c) * 0.28
        + f64::from(r) * 0.25
        + f64::from(e) * 0.18
        + f64::from(p) * 0.17
        + f64::from(t) * 0.12)
        .round() as i32;
    (overall.clamp(35, 99), subscores)
}

fn editorial_score(opening: &str, sentences: &[String], duration: f64) -> (i32, bool) {
    let opening = LEAD_DASH.replace(opening, "");
    let tail = sentences.last().expect("a boundary ends a sentence");
    let mut payoff = 0;
    let mut saw_obstacle = false;
    for sentence in sentences {
        let obstacle = OBSTACLE.is_match(sentence);
        let response = RESPONSE.is_match(sentence);
        let detail = DETAIL.is_match(sentence);
        let measured = MEASURED.is_match(sentence);
        if (saw_obstacle || obstacle) && response {
            payoff = payoff.max(16);
        } else if response && (detail || measured) {
            payoff = payoff.max(9);
        }
        if measured && ANALOGY.is_match(sentence) {
            payoff = payoff.max(20);
        } else if measured && detail {
            payoff = payoff.max(15);
        } else if detail && !CONTINUATION.is_match(sentence) {
            payoff = payoff.max(3);
        }
        saw_obstacle |= obstacle;
    }
    let unsupported_question = QUESTION.is_match(&opening)
        && sentences
            .iter()
            .skip(1)
            .filter(|s| !UNFINISHED_ANSWER.is_match(s))
            .map(|s| words(s).count())
            .sum::<usize>()
            < 12;
    let dangling = question_or_setup(tail) || UNFINISHED_ANSWER.is_match(tail);
    let detour = sentences
        .iter()
        .skip(1)
        .take(sentences.len().saturating_sub(2))
        .filter(|s| question_or_setup(s))
        .count() as i32;
    let penalty = 6 * DEPENDENT_OPENING.is_match(&opening) as i32
        + 9 * HOUSEKEEPING.is_match(&opening) as i32
        + 7 * CONVERSATIONAL_SETUP.is_match(&opening) as i32
        + 12 * unsupported_question as i32
        + 12 * dangling as i32
        + 8 * POSTPONED_RESOLUTION.is_match(tail) as i32
        + 4 * detour
        + (((duration - 24.0) * 0.65).round() as i32).max(0);
    (payoff - penalty, payoff >= 9)
}

fn question_or_setup(text: &str) -> bool {
    QUESTION.is_match(text) || CONTINUATION.is_match(text) || CONVERSATIONAL_SETUP.is_match(text)
}

fn append(out: &mut String, text: &str) {
    if !out.is_empty() {
        out.push(' ');
    }
    out.push_str(text);
}

pub fn select_sentence_candidates(input: &Selection) -> Vec<Candidate> {
    let from = input.timeframe_start_sec;
    let to = input.timeframe_end_sec;
    if ![from, to, input.duration_min_sec, input.duration_max_sec]
        .iter()
        .all(|v| v.is_finite())
    {
        return Vec::new();
    }
    let min = 15.0_f64.max(input.duration_min_sec);
    let max = 60.0_f64.min(input.duration_max_sec);
    if from < 0.0 || min > max || to - from < min - EPSILON {
        return Vec::new();
    }
    let mut cues: Vec<_> = input
        .cues
        .iter()
        .filter(|c| {
            c.start_sec.is_finite()
                && c.end_sec.is_finite()
                && c.start_sec >= 0.0
                && c.end_sec > c.start_sec
        })
        .filter_map(|c| {
            let text = words(&c.text).collect::<Vec<_>>().join(" ");
            (!text.is_empty()).then_some(Cue {
                start_sec: c.start_sec + 0.0,
                end_sec: c.end_sec,
                text,
            })
        })
        .collect();
    let mut seen = HashSet::new();
    cues.retain(|c| seen.insert((c.start_sec.to_bits(), c.end_sec.to_bits(), c.text.clone())));
    cues.sort_by(|a, b| {
        a.start_sec
            .total_cmp(&b.start_sec)
            .then(a.end_sec.total_cmp(&b.end_sec))
    });

    let ends: Vec<_> = cues
        .iter()
        .map(|c| TERMINAL.is_match(&c.text) && !ABBREVIATION.is_match(&c.text))
        .collect();
    let mut earlier_end = f64::NEG_INFINITY;
    let mut ranked = Vec::new();
    for (i, first) in cues.iter().enumerate() {
        let valid_start = first.start_sec >= earlier_end - EPSILON
            && if i == 0 {
                input.first_cue_may_start_sentence
            } else {
                ends[i - 1]
            };
        earlier_end = earlier_end.max(first.end_sec);
        if !valid_start || first.start_sec < from || first.start_sec > to - min + EPSILON {
            continue;
        }
        let mut excerpt = String::new();
        let mut end_sec = first.start_sec;
        let mut opening_line = String::new();
        let mut sentence = String::new();
        let mut sentences = Vec::new();
        let mut best: Option<Candidate> = None;
        for j in i..cues.len() {
            let cue = &cues[j];
            if cue.start_sec >= to || (j > i && cue.start_sec - end_sec > 2.5) {
                break;
            }
            end_sec = end_sec.max(cue.end_sec);
            let duration = end_sec - first.start_sec;
            if end_sec > to || duration > max + EPSILON {
                break;
            }
            append(&mut excerpt, &cue.text);
            append(&mut sentence, &cue.text);
            if utf16_len(&excerpt) > 4_000 {
                break;
            }
            if !ends[j]
                || cues
                    .get(j + 1)
                    .is_some_and(|next| next.start_sec < end_sec - EPSILON)
            {
                continue;
            }
            sentences.push(std::mem::take(&mut sentence));
            if opening_line.is_empty() {
                opening_line.clone_from(&excerpt);
            }
            if duration < min - EPSILON {
                continue;
            }
            let (overall, [hook, retention, emotion, clarity, trend]) =
                prepend_score(&excerpt, &opening_line);
            let (adjustment, payoff) = editorial_score(&opening_line, &sentences, duration);
            let overall_score = (overall + adjustment).clamp(35, 99);
            if best
                .as_ref()
                .is_some_and(|prior| prior.overall_score >= overall_score)
            {
                continue;
            }
            best = Some(Candidate {
                start_sec: first.start_sec,
                end_sec,
                suggested_start_sec: None,
                suggested_end_sec: None,
                auto_fixed: false,
                fix_confidence: "none",
                fix_note: None,
                summary: summary(&excerpt),
                one_line_reason: if payoff {
                    "The transcript contains a concrete explanation or payoff."
                } else {
                    "Starts and ends at timed sentence boundaries; ranked by transcript signals."
                },
                weak_trait_warning: None,
                overall_score,
                strength_label: if overall_score >= 80 {
                    "strong"
                } else if overall_score >= 65 {
                    "medium"
                } else {
                    "weak"
                },
                hook_score: hook,
                retention_score: retention,
                emotion_score: emotion,
                clarity_score: clarity,
                trend_score: trend,
                is_weaker_candidate: false,
                transcript_excerpt: excerpt.clone(),
            });
        }
        if let Some(candidate) = best {
            ranked.push(candidate);
        }
    }
    ranked.sort_by(|a, b| {
        b.overall_score
            .cmp(&a.overall_score)
            .then(a.start_sec.total_cmp(&b.start_sec))
            .then(a.end_sec.total_cmp(&b.end_sec))
    });
    let mut accepted: Vec<Candidate> = Vec::new();
    for next in ranked {
        if accepted.iter().any(|prior| {
            next.end_sec.min(prior.end_sec) - next.start_sec.max(prior.start_sec) > EPSILON
        }) {
            continue;
        }
        accepted.push(next);
        if accepted.len() == MAX_CANDIDATES {
            break;
        }
    }
    accepted
}
