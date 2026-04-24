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

use runtime_graph::{RuntimeCurveParameter, RuntimeCurveValueWrite, RuntimeSlotAudioWrite};
use std::f32::consts::PI;
use std::path::PathBuf;
use std::process;
use synth::{EngineCommand, SamplerEngine};

fn main() {
  if let Err(error) = run() {
    eprintln!("[engine-scheduler-batch-mixed-smoke] {error}");
    process::exit(1);
  }
}

fn run() -> Result<(), String> {
  let sample_rate = 48_000_u32;
  let frames = 256usize;
  let instrument_id = "scheduler-batch-mixed-sampler".to_string();
  let slot_offset = 96u64;
  let curve_offset = 160i32;
  let sound_font_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
    .join("..")
    .join("..")
    .join("sf2")
    .join("FluidR3_GM.sf2");

  let mut engine = SamplerEngine::new(sample_rate).map_err(|error| error.to_string())?;
  engine.handle_command(EngineCommand::ConfigureSampler {
    instrument_id: instrument_id.clone(),
    sound_font_path: Some(sound_font_path.to_string_lossy().to_string()),
    bank: 0,
    preset: 0,
    gain_db: -18.0,
  });

  engine.handle_command(EngineCommand::ApplySchedulerBatch {
    note_events: vec![ScheduledEvent {
      sample_pos: 0,
      instrument_id,
      pitch: 60,
      vel: 100,
      note_on: true,
    }],
    curve_value_writes: vec![RuntimeCurveValueWrite {
      target_id: "system:master-mixer".to_string(),
      parameter: RuntimeCurveParameter::MixerVolumeDb,
      value: -24.0,
      sample_offset: curve_offset,
      ramp_duration_samples: 0,
    }],
    slot_audio_writes: vec![RuntimeSlotAudioWrite {
      slot_id: "system:strudel-source:audio-out".to_string(),
      samples: build_test_audio_block(sample_rate as f32, frames),
      sample_offset: slot_offset as i32,
    }],
  });

  let mut rendered = vec![0.0_f32; frames * 2];
  engine.render(&mut rendered, frames);

  let first_end = slot_offset as usize * 2;
  let second_end = curve_offset as usize * 2;

  let rms_note_only = rms_level(&rendered[..first_end]);
  let rms_note_plus_slot = rms_level(&rendered[first_end..second_end]);
  let rms_after_curve = rms_level(&rendered[second_end..]);

  println!("slot-offset: {slot_offset}");
  println!("curve-offset: {curve_offset}");
  println!("rms-note-only: {rms_note_only}");
  println!("rms-note-plus-slot: {rms_note_plus_slot}");
  println!("rms-after-curve: {rms_after_curve}");

  if rms_note_only <= 0.00001 {
    return Err("Expected audible sampler note before slot offset.".to_string());
  }
  if rms_note_plus_slot <= rms_note_only {
    return Err(format!(
      "Expected slot audio write to increase energy in the middle segment, note-only={rms_note_only} note-plus-slot={rms_note_plus_slot}"
    ));
  }
  if rms_after_curve >= rms_note_plus_slot {
    return Err(format!(
      "Expected mixer curve write to reduce output after curve offset, middle={rms_note_plus_slot} after={rms_after_curve}"
    ));
  }

  Ok(())
}

fn build_test_audio_block(sample_rate: f32, frames: usize) -> Vec<f32> {
  let mut output = vec![0.0_f32; frames * 2];
  for frame_index in 0..frames {
    let time = frame_index as f32 / sample_rate;
    let left = (2.0 * PI * 220.0 * time).sin() * 0.35;
    let right = (2.0 * PI * 330.0 * time).sin() * 0.35;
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
