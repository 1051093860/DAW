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
use std::process;
use synth::{EngineCommand, SamplerEngine};

fn main() {
  if let Err(error) = run() {
    eprintln!("[engine-vst3-smoke] {error}");
    process::exit(1);
  }
}

fn run() -> Result<(), String> {
  let args = std::env::args().collect::<Vec<_>>();
  if args.len() < 3 {
    print_usage();
    return Err("Missing command arguments.".to_string());
  }

  let plugin_path = args[1].clone();
  let output_path = args[2].clone();
  let sample_rate = 48_000_u32;
  let block_size = 256_usize;
  let total_frames = sample_rate as usize * 2;
  let note_off_frame = sample_rate as usize;
  let instrument_id = "smoke-vst3".to_string();

  let mut engine = SamplerEngine::new(sample_rate).map_err(|error| error.to_string())?;
  let slot = vst3::prepare_runtime_slot(
    &plugin_path,
    None,
    sample_rate as f64,
    vst3::DEFAULT_MAX_BLOCK_SIZE,
  )?;

  engine.handle_command(EngineCommand::ConfigureVst3 {
    instrument_id: instrument_id.clone(),
    slot: Some(slot),
  });

  let mut rendered = vec![0.0_f32; total_frames * 2];
  let mut peak_level = 0.0_f32;
  let mut frame_cursor = 0usize;

  while frame_cursor < total_frames {
    let frames_this_block = (total_frames - frame_cursor).min(block_size);

    if frame_cursor == 0 {
      engine.handle_event(&ScheduledEvent {
        sample_pos: 0,
        instrument_id: instrument_id.clone(),
        pitch: 60,
        vel: 100,
        note_on: true,
      });
    }

    if frame_cursor == note_off_frame {
      engine.handle_event(&ScheduledEvent {
        sample_pos: note_off_frame as u64,
        instrument_id: instrument_id.clone(),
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
  eprintln!("  cargo run --bin engine-vst3-smoke -- <plugin-path> <output-wav>");
}