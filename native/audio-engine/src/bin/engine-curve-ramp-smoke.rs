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

use runtime_graph::{RuntimeCurveParameter, RuntimeCurveValueWrite};
use std::f32::consts::PI;
use std::process;
use synth::{EngineCommand, SamplerEngine};

fn main() {
  if let Err(error) = run() {
    eprintln!("[engine-curve-ramp-smoke] {error}");
    process::exit(1);
  }
}

fn run() -> Result<(), String> {
  let sample_rate = 48_000_u32;
  let frames = 384usize;
  let curve_offset = 96i32;
  let ramp_duration = 128i32;
  let mut engine = SamplerEngine::new(sample_rate).map_err(|error| error.to_string())?;

  engine.handle_command(EngineCommand::ApplySchedulerBatch {
    note_events: Vec::new(),
    curve_value_writes: vec![RuntimeCurveValueWrite {
      target_id: "system:master-mixer".to_string(),
      parameter: RuntimeCurveParameter::MixerVolumeDb,
      value: -30.0,
      sample_offset: curve_offset,
      ramp_duration_samples: ramp_duration,
    }],
    slot_audio_writes: vec![runtime_graph::RuntimeSlotAudioWrite {
      slot_id: "system:strudel-source:audio-out".to_string(),
      samples: build_test_audio_block(sample_rate as f32, frames),
      sample_offset: 0,
    }],
  });

  let mut rendered = vec![0.0_f32; frames * 2];
  engine.render(&mut rendered, frames);

  let pre_end = curve_offset as usize * 2;
  let ramp_end = ((curve_offset + ramp_duration) as usize).min(frames) * 2;
  let mid_start = pre_end + ((ramp_end - pre_end) / 3);
  let mid_end = pre_end + (((ramp_end - pre_end) * 2) / 3);

  let rms_before = rms_level(&rendered[..pre_end]);
  let rms_mid = rms_level(&rendered[mid_start..mid_end]);
  let rms_after = rms_level(&rendered[ramp_end..]);

  println!("curve-offset: {curve_offset}");
  println!("ramp-duration: {ramp_duration}");
  println!("rms-before: {rms_before}");
  println!("rms-mid: {rms_mid}");
  println!("rms-after: {rms_after}");

  if !(rms_before > rms_mid && rms_mid > rms_after) {
    return Err(format!(
      "Expected linear ramp decay across segments, before={rms_before} mid={rms_mid} after={rms_after}"
    ));
  }

  Ok(())
}

fn build_test_audio_block(sample_rate: f32, frames: usize) -> Vec<f32> {
  let mut output = vec![0.0_f32; frames * 2];
  for frame_index in 0..frames {
    let time = frame_index as f32 / sample_rate;
    let left = (2.0 * PI * 220.0 * time).sin() * 0.25;
    let right = (2.0 * PI * 330.0 * time).sin() * 0.25;
    let sample_index = frame_index * 2;
    output[sample_index] = left;
    output[sample_index + 1] = right;
  }
  output
}

fn rms_level(samples: &[f32]) -> f32 {
  if samples.is_empty() {
    return 0.0;
  }

  let sum = samples.iter().map(|sample| sample * sample).sum::<f32>();
  (sum / samples.len() as f32).sqrt()
}
