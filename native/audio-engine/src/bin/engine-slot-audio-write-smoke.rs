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

use std::f32::consts::PI;
use std::process;
use synth::{EngineCommand, SamplerEngine};

fn main() {
  if let Err(error) = run() {
    eprintln!("[engine-slot-audio-write-smoke] {error}");
    process::exit(1);
  }
}

fn run() -> Result<(), String> {
  let sample_rate = 48_000_u32;
  let frames = 512usize;
  let mut engine = SamplerEngine::new(sample_rate).map_err(|error| error.to_string())?;
  let samples = build_test_audio_block(sample_rate as f32, frames);

  engine.handle_command(EngineCommand::ApplySchedulerBatch {
    note_events: Vec::new(),
    curve_value_writes: Vec::new(),
    slot_audio_writes: vec![runtime_graph::RuntimeSlotAudioWrite {
      slot_id: "system:strudel-source:audio-out".to_string(),
      samples,
      sample_offset: 0,
    }],
  });

  let mut rendered = vec![0.0_f32; frames * 2];
  engine.render(&mut rendered, frames);
  let peak = rendered.iter().fold(0.0_f32, |value, sample| value.max(sample.abs()));

  println!("peak-level: {peak}");
  if peak <= 0.0 {
    return Err("Expected non-silent output from slot audio write.".to_string());
  }

  Ok(())
}

fn build_test_audio_block(sample_rate: f32, frames: usize) -> Vec<f32> {
  let mut output = vec![0.0_f32; frames * 2];
  for frame_index in 0..frames {
    let time = frame_index as f32 / sample_rate;
    let left = (2.0 * PI * 220.0 * time).sin() * 0.2;
    let right = (2.0 * PI * 330.0 * time).sin() * 0.2;
    let sample_index = frame_index * 2;
    output[sample_index] = left;
    output[sample_index + 1] = right;
  }
  output
}
