use virality_rust_clip::moments;

use serde::{Deserialize, Serialize};
use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::{self, BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const MAX_CUES: usize = 500;
const MAX_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Job {
    source: PathBuf,
    output: PathBuf,
    source_duration_sec: f64,
    input_format: InputFormat,
    start_sec: f64,
    end_sec: f64,
    aspect_ratio: Aspect,
    resolution: Resolution,
    watermarked: bool,
    caption_cues: Vec<Cue>,
    crop_offset_x: f64,
    appearance: Option<Appearance>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum InputFormat {
    Mov,
    Matroska,
}

#[derive(Deserialize)]
enum Aspect {
    #[serde(rename = "9:16")]
    Portrait,
    #[serde(rename = "16:9")]
    Landscape,
    #[serde(rename = "1:1")]
    Square,
}

#[derive(Deserialize)]
enum Resolution {
    #[serde(rename = "720p")]
    Hd,
    #[serde(rename = "1080p")]
    FullHd,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Cue {
    start_sec: f64,
    end_sec: f64,
    text: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Appearance {
    caption_style: Option<String>,
    font_family: Option<String>,
    primary_color: Option<String>,
    accent_color: Option<String>,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
enum ResultLine {
    Ok { encode_ms: f64, probe_ms: f64 },
    Error { message: &'static str },
}

#[derive(Deserialize)]
struct Probe {
    format: ProbeFormat,
    streams: Vec<ProbeTrack>,
}

#[derive(Deserialize)]
struct ProbeFormat {
    duration: String,
}

#[derive(Deserialize)]
struct ProbeTrack {
    codec_type: String,
    codec_name: String,
    width: Option<u32>,
    height: Option<u32>,
}

fn dimensions(aspect: &Aspect, resolution: &Resolution) -> (u32, u32) {
    let short = match resolution {
        Resolution::Hd => 720,
        Resolution::FullHd => 1080,
    };
    let long = short * 16 / 9;
    match aspect {
        Aspect::Portrait => (short, long),
        Aspect::Landscape => (long, short),
        Aspect::Square => (short, short),
    }
}

fn relative_cues(cues: Vec<Cue>, start: f64, end: f64) -> Vec<Cue> {
    let mut clipped: Vec<_> = cues
        .into_iter()
        .filter_map(|cue| {
            let mut clean = String::with_capacity(cue.text.len());
            let mut in_control_run = false;
            for c in cue.text.chars() {
                if c <= '\u{1f}' || c == '\u{7f}' {
                    if !in_control_run {
                        clean.push(' ');
                    }
                    in_control_run = true;
                } else {
                    clean.push(c);
                    in_control_run = false;
                }
            }
            let mut units = 0;
            let text: String = clean
                .trim_matches(|c: char| c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace()))
                .chars()
                .take_while(|c| {
                    units += c.len_utf16();
                    units <= 1000
                })
                .collect();
            let start_sec = cue.start_sec.max(start) - start;
            let end_sec = cue.end_sec.min(end) - start;
            (!text.is_empty() && end_sec > start_sec).then_some(Cue {
                text,
                start_sec,
                end_sec,
            })
        })
        .collect();
    clipped.sort_by(|a, b| {
        a.start_sec
            .total_cmp(&b.start_sec)
            .then(a.end_sec.total_cmp(&b.end_sec))
    });
    clipped
}

fn timestamp(seconds: f64, scale: u64) -> String {
    let ticks = (seconds * scale as f64).round() as u64;
    let whole = ticks / scale;
    let h = whole / 3600;
    let m = whole / 60 % 60;
    let s = whole % 60;
    let frac = ticks % scale;
    if scale == 100 {
        format!("{h}:{m:02}:{s:02}.{frac:02}")
    } else {
        format!("{h:02}:{m:02}:{s:02}.{frac:03}")
    }
}

fn as_vtt(cues: &[Cue]) -> String {
    let content = cues
        .iter()
        .filter(|c| (c.end_sec * 1000.0).round() > (c.start_sec * 1000.0).round())
        .map(|c| {
            format!(
                "{} --> {}\n{}\n",
                timestamp(c.start_sec, 1000),
                timestamp(c.end_sec, 1000),
                c.text
                    .replace('&', "&amp;")
                    .replace('<', "&lt;")
                    .replace('>', "&gt;")
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    format!("WEBVTT\n\n{content}")
}

fn to_ass_color(value: Option<&str>, fallback: &str) -> String {
    let rgb = value
        .and_then(|s| s.strip_prefix('#'))
        .filter(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .unwrap_or(fallback);
    format!("&H00{}{}{}", &rgb[4..6], &rgb[2..4], &rgb[..2])
}

fn as_ass(
    cues: &[Cue],
    width: u32,
    height: u32,
    duration: f64,
    watermarked: bool,
    appearance: &Appearance,
) -> String {
    let style = appearance.caption_style.as_deref().unwrap_or("");
    let boxed = matches!(style, "boxed_word" | "high_contrast");
    let minimal = style == "clean_minimal";
    let primary = to_ass_color(appearance.primary_color.as_deref(), "ffffff");
    let accent = to_ass_color(appearance.accent_color.as_deref(), "bef264");
    let outline_color = if style == "bold_lime" {
        &accent
    } else {
        "&H00000000"
    };
    let font = appearance
        .font_family
        .as_deref()
        .filter(|name| {
            matches!(
                *name,
                "Geist" | "Inter" | "Space Grotesk" | "Plus Jakarta Sans"
            )
        })
        .unwrap_or("DejaVu Sans");
    let short = f64::from(width.min(height));
    let font_size = (short * if minimal { 0.043 } else { 0.055 }).round() as u32;
    let margin = (short * 0.065).round() as u32;
    let watermark_size = (short * 0.037).round() as u32;
    let bold = if minimal { 0 } else { -1 };
    let border_style = if boxed { 3 } else { 1 };
    let outline = if boxed { 5 } else { 2 };
    let shadow = u8::from(!minimal);
    let mut output = format!(
        "[Script Info]\nScriptType: v4.00+\nPlayResX: {width}\nPlayResY: {height}\n\
WrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\n\
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n\
Style: Captions,{font},{font_size},{primary},{primary},{outline_color},&H80000000,{bold},0,0,0,100,100,0,0,{border_style},{outline},{shadow},2,{margin},{margin},{margin},1\n\
Style: Watermark,DejaVu Sans,{watermark_size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,2,1,9,{margin},{margin},{margin},1\n\n\
[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    );
    for cue in cues {
        if (cue.end_sec * 100.0).round() <= (cue.start_sec * 100.0).round() {
            continue;
        }
        let text = cue
            .text
            .replace('{', "｛")
            .replace('}', "｝")
            .replace('\\', "＼");
        output.push_str(&format!(
            "Dialogue: 0,{},{},Captions,,0,0,0,,{text}\n",
            timestamp(cue.start_sec, 100),
            timestamp(cue.end_sec, 100)
        ));
    }
    if watermarked {
        output.push_str(&format!(
            "Dialogue: 1,0:00:00.00,{},Watermark,,0,0,0,,VIRALITY\n",
            timestamp(duration, 100)
        ));
    }
    output
}

fn run(mut command: Command, timeout: Duration) -> io::Result<f64> {
    let started = Instant::now();
    let mut child = command.stdin(Stdio::null()).stderr(Stdio::null()).spawn()?;
    loop {
        if let Some(status) = child.try_wait()? {
            return if status.success() {
                Ok(started.elapsed().as_secs_f64() * 1000.0)
            } else {
                Err(io::Error::other("media process failed"))
            };
        }
        if started.elapsed() >= timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "media process timed out",
            ));
        }
        std::thread::sleep(Duration::from_millis(2));
    }
}

fn render(job: Job) -> Result<(f64, f64), Box<dyn std::error::Error>> {
    let duration = job.end_sec - job.start_sec;
    if !job.source.is_absolute()
        || !job.output.is_absolute()
        || !job.source.is_file()
        || !(0.1..=180.0).contains(&duration)
        || job.start_sec < 0.0
        || job.end_sec > job.source_duration_sec
        || job.caption_cues.len() > MAX_CUES
    {
        return Err("invalid clip request".into());
    }
    let (width, height) = dimensions(&job.aspect_ratio, &job.resolution);
    let directory = tempfile::Builder::new()
        .prefix("virality-rust-render-")
        .tempdir()?;
    let output = directory.path().join("clip.mp4");
    let cues = relative_cues(job.caption_cues, job.start_sec, job.end_sec);
    let use_ass = !cues.is_empty() || job.watermarked;
    if use_ass {
        fs::write(
            directory.path().join("captions.ass"),
            as_ass(
                &cues,
                width,
                height,
                duration,
                job.watermarked,
                &job.appearance.unwrap_or_default(),
            ),
        )?;
    }
    let x_ratio = (50.0 - job.crop_offset_x.clamp(-50.0, 50.0)) / 100.0;
    let filter = format!(
        "crop=w='max(2,2*trunc(min(iw,ih*{width}/{height}/sar)/2))':h='max(2,2*trunc(min(ih,iw*sar*{height}/{width})/2))':x='(iw-ow)*{x_ratio:.4}':y='(ih-oh)/2',scale={width}:{height},setsar=1,fps=30{}",
        if use_ass { ",ass=captions.ass" } else { "" }
    );
    let mut ffmpeg = Command::new("ffmpeg");
    ffmpeg
        .current_dir(directory.path())
        .env("XDG_CACHE_HOME", directory.path())
        .stdout(Stdio::null())
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-n",
            "-filter_threads",
            "2",
            "-threads",
            "2",
            "-max_pixels",
            "20000000",
            "-ss",
            &format!("{:.6}", job.start_sec),
            "-protocol_whitelist",
            "file",
            "-f",
            match job.input_format {
                InputFormat::Mov => "mov",
                InputFormat::Matroska => "matroska",
            },
        ]);
    if matches!(job.input_format, InputFormat::Mov) {
        ffmpeg.args(["-enable_drefs", "0", "-use_absolute_path", "0"]);
    }
    ffmpeg
        .arg("-i")
        .arg(&job.source)
        .args([
            "-map",
            "0:V:0",
            "-map",
            "0:a:0?",
            "-map_metadata",
            "-1",
            "-map_chapters",
            "-1",
            "-t",
            &format!("{duration:.6}"),
            "-vf",
            &filter,
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "veryfast",
            "-crf",
            "22",
            "-threads:v",
            "2",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-ac",
            "2",
            "-movflags",
            "+faststart",
            "-fs",
            &(MAX_BYTES + 1).to_string(),
            "-f",
            "mp4",
        ])
        .arg(&output);
    let encode_ms = run(ffmpeg, Duration::from_secs(120))?;
    if !(1..=MAX_BYTES).contains(&fs::metadata(&output)?.len()) {
        return Err("invalid output length".into());
    }
    let probe_output = directory.path().join("probe.json");
    let mut ffprobe = Command::new("ffprobe");
    ffprobe
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-f",
            "mov",
            "-show_entries",
            "format=duration:stream=codec_type,codec_name,width,height",
            "-of",
            "json",
        ])
        .arg(&output)
        .stdout(File::create(&probe_output)?);
    let probe_ms = run(ffprobe, Duration::from_secs(10))?;
    if fs::metadata(&probe_output)?.len() > 256 * 1024 {
        return Err("invalid probe length".into());
    }
    let probe: Probe = serde_json::from_slice(&fs::read(&probe_output)?)?;
    let actual = probe.format.duration.parse::<f64>()?;
    if !actual.is_finite()
        || (actual - duration).abs() > 0.25
        || !probe.streams.iter().any(|s| {
            s.codec_type == "video"
                && s.codec_name == "h264"
                && s.width == Some(width)
                && s.height == Some(height)
        })
    {
        return Err("incorrect output format".into());
    }
    write_new(&job.output, &fs::read(output)?)?;
    write_new(&job.output.with_extension("vtt"), as_vtt(&cues).as_bytes())?;
    Ok((encode_ms, probe_ms))
}

fn write_new(path: &Path, data: &[u8]) -> io::Result<()> {
    let mut file = File::create_new(path)?;
    file.write_all(data)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mode = std::env::args_os().nth(1);
    if mode.as_deref() == Some(OsStr::new("moments")) {
        let mut input = String::new();
        io::stdin().read_to_string(&mut input)?;
        let input: moments::Selection = serde_json::from_str(&input)?;
        serde_json::to_writer(
            io::stdout().lock(),
            &moments::select_sentence_candidates(&input),
        )?;
        return Ok(());
    }
    if mode.as_deref() != Some(OsStr::new("render-worker")) {
        eprintln!("Usage: virality-rust-clip {{moments|render-worker}} < JSON");
        std::process::exit(2);
    }
    let mut stdout = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let line = line?;
        let result = match serde_json::from_str(&line) {
            Ok(job) => match render(job) {
                Ok((encode_ms, probe_ms)) => ResultLine::Ok {
                    encode_ms,
                    probe_ms,
                },
                Err(_) => ResultLine::Error {
                    message: "could not render this local clip",
                },
            },
            Err(_) => ResultLine::Error {
                message: "invalid local clip request",
            },
        };
        serde_json::to_writer(&mut stdout, &result)?;
        writeln!(stdout)?;
        stdout.flush()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caption_bounds_and_escaping_match_the_export_contract() {
        let cues = relative_cues(
            vec![
                Cue {
                    start_sec: 0.0,
                    end_sec: 0.25,
                    text: "excluded".into(),
                },
                Cue {
                    start_sec: 0.5,
                    end_sec: 2.0,
                    text: " A <&>\n\t B ".into(),
                },
            ],
            0.75,
            1.75,
        );
        assert_eq!(
            as_vtt(&cues),
            "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nA &lt;&amp;&gt;  B\n"
        );
        assert!(
            as_ass(&cues, 720, 1280, 1.0, true, &Appearance::default())
                .contains("Dialogue: 1,0:00:00.00,0:00:01.00,Watermark")
        );
    }
}
