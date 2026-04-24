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
    eprintln!("[engine-sample-offset-curve-smoke] {error}");
    process::exit(1);
  }
}

fn run() -> Result<(), String> {
  let sample_rate = 48_000_u32;
  let frames = 256usize;
  let curve_offset = 128i32;
  let ramp_duration = 64i32;
  let mut engine = SamplerEngine::new(sample_rate).map_err(|error| error.to_string())?;

  engine.handle_command(EngineCommand::ApplySchedulerBatch {
    note_events: Vec::new(),
    curve_value_writes: vec![RuntimeCurveValueWrite {
      target_id: "system:master-mixer".to_string(),
      parameter: RuntimeCurveParameter::MixerVolumeDb,
      value: -24.0,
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

  let split_index = curve_offset as usize * 2;
  let ramp_end_index = ((curve_offset + ramp_duration) as usize).min(frames) * 2;
  let peak_before = peak_level(&rendered[..split_index]);
  let peak_during = peak_level(&rendered[split_index..ramp_end_index]);
  let peak_after = peak_level(&rendered[ramp_end_index..]);
  let rms_before = rms_level(&rendered[..split_index]);
  let rms_during = rms_level(&rendered[split_index..ramp_end_index]);
  let rms_after = rms_level(&rendered[ramp_end_index..]);

  println!("curve-offset: {curve_offset}");
  println!("ramp-duration: {ramp_duration}");
  println!("peak-before: {peak_before}");
  println!("peak-during: {peak_during}");
  println!("peak-after: {peak_after}");
  println!("rms-before: {rms_before}");
  println!("rms-during: {rms_during}");
  println!("rms-after: {rms_after}");

  if peak_before <= 0.0001 || rms_before <= 0.0001 {
    return Err("Expected audible output before curve offset.".to_string());
  }
  if !(peak_before > peak_during && peak_during > peak_after) || !(rms_before > rms_during && rms_during > rms_after) {
    return Err(format!(
      "Expected ramped output decay, peak-before={peak_before} peak-during={peak_during} peak-after={peak_after} rms-before={rms_before} rms-during={rms_during} rms-after={rms_after}"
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

fn peak_level(samples: &[f32]) -> f32 {
  samples.iter().fold(0.0_f32, |peak, sample| peak.max(sample.abs()))
}

fn rms_level(samples: &[f32]) -> f32 {
  if samples.is_empty() {
    return 0.0;
  }

  let sum = samples.iter().map(|sample| sample * sample).sum::<f32>();
  (sum / samples.len() as f32).sqrt()
}
