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

use runtime_graph::{
  InstrumentLane, RuntimeCurveParameter, RuntimeCurveValueWrite, RuntimeEdge, RuntimeGraphPlan,
  RuntimeNode, RuntimeNodeKind, RuntimeSlot, RuntimeSlotDirection, RuntimeSlotSignalType,
};
use std::path::PathBuf;
use std::process;
use synth::{EngineCommand, SamplerEngine};

const SURGE_GLOBAL_VOLUME_PARAM_ID: u32 = 1_336_600_346;

fn main() {
  if let Err(error) = run() {
    eprintln!("[engine-vst3-param-ramp-smoke] {error}");
    process::exit(1);
  }
}

fn run() -> Result<(), String> {
  let args = std::env::args().collect::<Vec<_>>();
  let instrument_plugin_path = if args.len() >= 2 {
    args[1].clone()
  } else {
    default_surge_xt_path()
  };

  let sample_rate = 48_000_u32;
  let block_size = 512usize;
  let param_offset = 160i32;
  let ramp_duration = 224i32;
  let lane_id = "vst3-ramp-smoke-lane".to_string();
  let lane_node_id = format!("lane:{lane_id}:instrument-device");
  let lane_note_input_slot_id = format!("lane:{lane_id}:note-in");
  let lane_audio_output_slot_id = format!("lane:{lane_id}:audio-out");
  let mixer_node_id = "vst3-ramp-smoke:mixer".to_string();
  let mixer_input_slot_id = "vst3-ramp-smoke:mixer:audio-in".to_string();
  let mixer_output_slot_id = "vst3-ramp-smoke:mixer:audio-out".to_string();

  let mut engine = SamplerEngine::new(sample_rate).map_err(|error| error.to_string())?;
  let instrument_slot = vst3::prepare_runtime_slot(
    &instrument_plugin_path,
    None,
    sample_rate as f64,
    vst3::DEFAULT_MAX_BLOCK_SIZE,
  )?;

  engine.handle_command(EngineCommand::ApplyRuntimeGraph {
    plan: RuntimeGraphPlan {
      nodes: vec![
        RuntimeNode {
          id: lane_node_id.clone(),
          name: "VST3 Ramp Smoke Instrument Lane".to_string(),
          kind: RuntimeNodeKind::InstrumentDevice,
          inputs: vec![lane_note_input_slot_id.clone()],
          outputs: vec![lane_audio_output_slot_id.clone()],
        },
        RuntimeNode {
          id: mixer_node_id.clone(),
          name: "VST3 Ramp Smoke Mixer".to_string(),
          kind: RuntimeNodeKind::MixerDevice,
          inputs: vec![mixer_input_slot_id.clone()],
          outputs: vec![mixer_output_slot_id.clone()],
        },
      ],
      slots: vec![
        RuntimeSlot {
          id: lane_note_input_slot_id.clone(),
          owner_node_id: lane_node_id.clone(),
          direction: RuntimeSlotDirection::Input,
          signal_type: RuntimeSlotSignalType::NoteStream,
          channel_layout: None,
        },
        RuntimeSlot {
          id: lane_audio_output_slot_id.clone(),
          owner_node_id: lane_node_id.clone(),
          direction: RuntimeSlotDirection::Output,
          signal_type: RuntimeSlotSignalType::AudioStream,
          channel_layout: Some(runtime_graph::RuntimeChannelLayout::Stereo),
        },
        RuntimeSlot {
          id: mixer_input_slot_id.clone(),
          owner_node_id: mixer_node_id.clone(),
          direction: RuntimeSlotDirection::Input,
          signal_type: RuntimeSlotSignalType::AudioStream,
          channel_layout: Some(runtime_graph::RuntimeChannelLayout::Stereo),
        },
        RuntimeSlot {
          id: mixer_output_slot_id.clone(),
          owner_node_id: mixer_node_id.clone(),
          direction: RuntimeSlotDirection::Output,
          signal_type: RuntimeSlotSignalType::AudioStream,
          channel_layout: Some(runtime_graph::RuntimeChannelLayout::Stereo),
        },
      ],
      edges: vec![
        RuntimeEdge {
          from_slot_id: lane_audio_output_slot_id.clone(),
          to_slot_id: mixer_input_slot_id.clone(),
          signal_type: RuntimeSlotSignalType::AudioStream,
          gain_db: 0.0,
          is_enabled: true,
        },
        RuntimeEdge {
          from_slot_id: mixer_output_slot_id.clone(),
          to_slot_id: "system:master-mixer:audio-in".to_string(),
          signal_type: RuntimeSlotSignalType::AudioStream,
          gain_db: 0.0,
          is_enabled: true,
        },
      ],
      instrument_lanes: vec![InstrumentLane {
        id: lane_id.clone(),
        order: 0,
        instrument_node_id: lane_node_id.clone(),
        note_input_slot_id: lane_note_input_slot_id.clone(),
        audio_output_slot_id: lane_audio_output_slot_id.clone(),
      }],
    },
  });

  engine.handle_command(EngineCommand::ConfigureVst3 {
    instrument_id: lane_id.clone(),
    slot: Some(instrument_slot),
  });

  engine.handle_event(&ScheduledEvent {
    sample_pos: 0,
    instrument_id: lane_id.clone(),
    pitch: 60,
    vel: 100,
    note_on: true,
  });

  let mut warmup_block = vec![0.0_f32; block_size * 2];
  engine.render(&mut warmup_block, block_size);

  engine.handle_command(EngineCommand::ApplySchedulerBatch {
    note_events: Vec::new(),
    curve_value_writes: vec![RuntimeCurveValueWrite {
      target_id: lane_node_id.clone(),
      parameter: RuntimeCurveParameter::Vst3Parameter(SURGE_GLOBAL_VOLUME_PARAM_ID),
      value: 1.0,
      sample_offset: param_offset,
      ramp_duration_samples: ramp_duration,
    }],
    slot_audio_writes: Vec::new(),
  });

  let mut automated_block = vec![0.0_f32; block_size * 2];
  engine.render(&mut automated_block, block_size);

  let pre_end = param_offset as usize * 2;
  let ramp_end = ((param_offset + ramp_duration) as usize).min(block_size) * 2;
  let mid_start = pre_end + ((ramp_end - pre_end) / 3);
  let mid_end = pre_end + (((ramp_end - pre_end) * 2) / 3);

  let rms_before = rms_level(&automated_block[..pre_end]);
  let rms_mid = rms_level(&automated_block[mid_start..mid_end]);
  let rms_after = rms_level(&automated_block[ramp_end..]);

  println!("plugin: {instrument_plugin_path}");
  println!("param-id: {SURGE_GLOBAL_VOLUME_PARAM_ID}");
  println!("param-offset: {param_offset}");
  println!("ramp-duration: {ramp_duration}");
  println!("rms-before: {rms_before}");
  println!("rms-mid: {rms_mid}");
  println!("rms-after: {rms_after}");

  if !(rms_before > 0.0 && rms_mid > 0.0 && rms_after > 0.0) {
    return Err("Expected audible output across VST3 ramp segments.".to_string());
  }
  let before_mid_delta = (rms_mid - rms_before).abs();
  let mid_after_delta = (rms_after - rms_mid).abs();
  if before_mid_delta < 0.01 || mid_after_delta < 0.01 {
    return Err(format!(
      "Expected non-flat VST3 ramp response across segments, before={rms_before} mid={rms_mid} after={rms_after} before-mid-delta={before_mid_delta} mid-after-delta={mid_after_delta}"
    ));
  }

  Ok(())
}

fn default_surge_xt_path() -> String {
  PathBuf::from(r"C:\Program Files\Common Files\VST3\Surge Synth Team\Surge XT.vst3")
    .to_string_lossy()
    .to_string()
}

fn rms_level(samples: &[f32]) -> f32 {
  if samples.is_empty() {
    return 0.0;
  }

  let sum = samples.iter().map(|sample| sample * sample).sum::<f32>();
  (sum / samples.len() as f32).sqrt()
}
