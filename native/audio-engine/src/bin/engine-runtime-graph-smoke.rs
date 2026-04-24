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

use hound::{SampleFormat, WavSpec, WavWriter};
use runtime_graph::{
  InstrumentLane, RuntimeEdge, RuntimeGraphPlan, RuntimeNode, RuntimeNodeKind, RuntimeSlot,
  RuntimeSlotDirection, RuntimeSlotSignalType,
};
use std::process;
use synth::{EngineCommand, SamplerEngine};

fn main() {
  if let Err(error) = run() {
    eprintln!("[engine-runtime-graph-smoke] {error}");
    process::exit(1);
  }
}

fn run() -> Result<(), String> {
  let args = std::env::args().collect::<Vec<_>>();
  if args.len() < 4 {
    print_usage();
    return Err("Missing command arguments.".to_string());
  }

  let instrument_plugin_path = args[1].clone();
  let effect_plugin_path = args[2].clone();
  let output_path = args[3].clone();

  let sample_rate = 48_000_u32;
  let block_size = 256_usize;
  let total_frames = sample_rate as usize * 2;
  let note_off_frame = sample_rate as usize;
  let lane_id = "smoke-lane".to_string();
  let lane_node_id = format!("lane:{lane_id}:instrument-device");
  let lane_note_input_slot_id = format!("lane:{lane_id}:note-in");
  let lane_audio_output_slot_id = format!("lane:{lane_id}:audio-out");
  let effect_node_id = "smoke:effect-device".to_string();
  let effect_input_slot_id = "smoke:effect-device:audio-in".to_string();
  let effect_output_slot_id = "smoke:effect-device:audio-out".to_string();

  let mut engine = SamplerEngine::new(sample_rate).map_err(|error| error.to_string())?;

  let instrument_slot = vst3::prepare_runtime_slot(
    &instrument_plugin_path,
    None,
    sample_rate as f64,
    vst3::DEFAULT_MAX_BLOCK_SIZE,
  )?;
  let effect_slot = vst3::prepare_runtime_slot(
    &effect_plugin_path,
    None,
    sample_rate as f64,
    vst3::DEFAULT_MAX_BLOCK_SIZE,
  )?;

  engine.handle_command(EngineCommand::ApplyRuntimeGraph {
    plan: RuntimeGraphPlan {
      nodes: vec![
        RuntimeNode {
          id: lane_node_id.clone(),
          name: "Smoke Instrument Lane".to_string(),
          kind: RuntimeNodeKind::InstrumentDevice,
          inputs: vec![lane_note_input_slot_id.clone()],
          outputs: vec![lane_audio_output_slot_id.clone()],
        },
        RuntimeNode {
          id: effect_node_id.clone(),
          name: "Smoke Effect Node".to_string(),
          kind: RuntimeNodeKind::EffectDevice,
          inputs: vec![effect_input_slot_id.clone()],
          outputs: vec![effect_output_slot_id.clone()],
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
          id: effect_input_slot_id.clone(),
          owner_node_id: effect_node_id.clone(),
          direction: RuntimeSlotDirection::Input,
          signal_type: RuntimeSlotSignalType::AudioStream,
          channel_layout: Some(runtime_graph::RuntimeChannelLayout::Stereo),
        },
        RuntimeSlot {
          id: effect_output_slot_id.clone(),
          owner_node_id: effect_node_id.clone(),
          direction: RuntimeSlotDirection::Output,
          signal_type: RuntimeSlotSignalType::AudioStream,
          channel_layout: Some(runtime_graph::RuntimeChannelLayout::Stereo),
        },
      ],
      edges: vec![
        RuntimeEdge {
          from_slot_id: lane_audio_output_slot_id.clone(),
          to_slot_id: effect_input_slot_id.clone(),
          signal_type: RuntimeSlotSignalType::AudioStream,
          gain_db: 0.0,
          is_enabled: true,
        },
        RuntimeEdge {
          from_slot_id: effect_output_slot_id.clone(),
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
  engine.handle_command(EngineCommand::ConfigureEffectVst3 {
    node_id: effect_node_id.clone(),
    slot: Some(effect_slot),
  });

  let mut rendered = vec![0.0_f32; total_frames * 2];
  let mut peak_level = 0.0_f32;
  let mut frame_cursor = 0usize;

  while frame_cursor < total_frames {
    let frames_this_block = (total_frames - frame_cursor).min(block_size);

    if frame_cursor == 0 {
      engine.handle_event(&ScheduledEvent {
        sample_pos: 0,
        instrument_id: lane_id.clone(),
        pitch: 60,
        vel: 100,
        note_on: true,
      });
    }

    if frame_cursor == note_off_frame {
      engine.handle_event(&ScheduledEvent {
        sample_pos: note_off_frame as u64,
        instrument_id: lane_id.clone(),
        pitch: 60,
        vel: 0,
        note_on: false,
      });
    }

    let block_slice = &mut rendered[frame_cursor * 2..(frame_cursor + frames_this_block) * 2];
    engine.render(block_slice, frames_this_block);
    for frame in block_slice.chunks_exact(2) {
      peak_level = peak_level.max(frame[0].abs()).max(frame[1].abs());
    }

    frame_cursor += frames_this_block;
  }

  write_wav_file(&output_path, sample_rate, &rendered)?;

  println!("rendered: {output_path}");
  println!("sample-rate: {sample_rate}");
  println!("frames: {total_frames}");
  println!("peak-level: {peak_level}");

  Ok(())
}

fn write_wav_file(output_path: &str, sample_rate: u32, samples: &[f32]) -> Result<(), String> {
  let path = std::path::PathBuf::from(output_path);
  if let Some(parent) = path.parent() {
    std::fs::create_dir_all(parent)
      .map_err(|error| format!("Failed to create output directory: {error}"))?;
  }

  let spec = WavSpec {
    channels: 2,
    sample_rate,
    bits_per_sample: 32,
    sample_format: SampleFormat::Float,
  };

  let mut writer = WavWriter::create(&path, spec)
    .map_err(|error| format!("Failed to create WAV file: {error}"))?;
  for sample in samples {
    writer
      .write_sample(*sample)
      .map_err(|error| format!("Failed to write WAV sample: {error}"))?;
  }
  writer
    .finalize()
    .map_err(|error| format!("Failed to finalize WAV file: {error}"))?;

  Ok(())
}

fn print_usage() {
  eprintln!("Usage:");
  eprintln!("  cargo run --bin engine-runtime-graph-smoke -- <instrument-vst3> <effect-vst3> <output-wav>");
}