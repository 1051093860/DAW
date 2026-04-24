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
  InstrumentLane, RuntimeCurveParameter, RuntimeCurveValueWrite, RuntimeEdge,
  RuntimeGraphPlan, RuntimeNode, RuntimeNodeKind, RuntimeSlot, RuntimeSlotDirection,
  RuntimeSlotSignalType,
};
use std::process;
use synth::{EngineCommand, SamplerEngine};

fn main() {
  if let Err(error) = run() {
    eprintln!("[engine-curve-value-write-smoke] {error}");
    process::exit(1);
  }
}

fn run() -> Result<(), String> {
  let args = std::env::args().collect::<Vec<_>>();
  if args.len() < 2 {
    print_usage();
    return Err("Missing command arguments.".to_string());
  }

  let instrument_plugin_path = args[1].clone();
  let sample_rate = 48_000_u32;
  let block_size = 256_usize;
  let lane_id = "curve-smoke-lane".to_string();
  let lane_node_id = format!("lane:{lane_id}:instrument-device");
  let lane_note_input_slot_id = format!("lane:{lane_id}:note-in");
  let lane_audio_output_slot_id = format!("lane:{lane_id}:audio-out");
  let mixer_node_id = "curve-smoke:mixer".to_string();
  let mixer_input_slot_id = "curve-smoke:mixer:audio-in".to_string();
  let mixer_output_slot_id = "curve-smoke:mixer:audio-out".to_string();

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
          name: "Curve Smoke Instrument Lane".to_string(),
          kind: RuntimeNodeKind::InstrumentDevice,
          inputs: vec![lane_note_input_slot_id.clone()],
          outputs: vec![lane_audio_output_slot_id.clone()],
        },
        RuntimeNode {
          id: mixer_node_id.clone(),
          name: "Curve Smoke Mixer".to_string(),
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

  let mut first_block = vec![0.0_f32; block_size * 2];
  engine.render(&mut first_block, block_size);

  engine.handle_command(EngineCommand::ApplySchedulerBatch {
    note_events: Vec::new(),
    curve_value_writes: vec![RuntimeCurveValueWrite {
      target_id: mixer_node_id.clone(),
      parameter: RuntimeCurveParameter::MixerVolumeDb,
      value: -24.0,
      sample_offset: 0,
      ramp_duration_samples: 0,
    }],
    slot_audio_writes: Vec::new(),
  });

  let mut second_block = vec![0.0_f32; block_size * 2];
  engine.render(&mut second_block, block_size);

  let peak_before = peak_level(&first_block);
  let peak_after = peak_level(&second_block);

  println!("peak-before: {peak_before}");
  println!("peak-after: {peak_after}");

  if peak_before <= 0.0 {
    return Err("Expected audible output before curve value write.".to_string());
  }
  if peak_after >= peak_before {
    return Err(format!(
      "Expected reduced output after mixer volume automation, before={peak_before} after={peak_after}"
    ));
  }

  Ok(())
}

fn peak_level(samples: &[f32]) -> f32 {
  samples.iter().fold(0.0_f32, |peak, sample| peak.max(sample.abs()))
}

fn print_usage() {
  eprintln!("Usage:");
  eprintln!("  cargo run --bin engine-curve-value-write-smoke -- <instrument-vst3>");
}
