#[path = "../vst3.rs"]
mod vst3;

#[path = "../runtime_graph.rs"]
mod runtime_graph;

pub struct ScheduledEvent {
  pub sample_pos: u64,
  pub instrument_id: String,
  pub pitch: u8,
  pub vel: u8,
  pub note_on: bool,
}

#[path = "../synth.rs"]
mod synth;

use std::path::PathBuf;
use std::process;
use synth::{EngineCommand, SamplerEngine};

fn main() {
  if let Err(error) = run() {
    eprintln!("[engine-sample-offset-note-smoke] {error}");
    process::exit(1);
  }
}

fn run() -> Result<(), String> {
  let sample_rate = 48_000_u32;
  let frames = 256usize;
  let note_offset = 96_i32;
  let instrument_id = "sample-offset-sampler".to_string();
  let sound_font_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..").join("sf2").join("FluidR3_GM.sf2");

  let mut engine = SamplerEngine::new(sample_rate).map_err(|error| error.to_string())?;
  engine.handle_command(EngineCommand::ConfigureSampler {
    instrument_id: instrument_id.clone(),
    sound_font_path: Some(sound_font_path.to_string_lossy().to_string()),
    bank: 0,
    preset: 0,
    gain_db: -6.0,
  });

  engine.handle_event_at_offset(
    &ScheduledEvent {
      sample_pos: note_offset as u64,
      instrument_id,
      pitch: 60,
      vel: 100,
      note_on: true,
    },
    note_offset,
  );

  let mut rendered = vec![0.0_f32; frames * 2];
  engine.render(&mut rendered, frames);

  let split_sample = note_offset as usize * 2;
  let peak_before = peak_level(&rendered[..split_sample]);
  let peak_after = peak_level(&rendered[split_sample..]);

  println!("frames: {frames}");
  println!("note-offset: {note_offset}");
  println!("peak-before: {peak_before}");
  println!("peak-after: {peak_after}");

  if peak_before > 0.00001 {
    return Err(format!("Expected silence before sample offset, got peak {peak_before}"));
  }
  if peak_after <= 0.0001 {
    return Err("Expected audible signal after sample offset note.".to_string());
  }

  Ok(())
}

fn peak_level(samples: &[f32]) -> f32 {
  samples.iter().fold(0.0_f32, |peak, sample| peak.max(sample.abs()))
}
