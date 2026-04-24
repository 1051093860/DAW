#[path = "../vst3.rs"]
mod vst3;

use hound::{SampleFormat, WavSpec, WavWriter};
use std::f32::consts::PI;
use std::process;

fn main() {
  if let Err(error) = run() {
    eprintln!("[vst3-effect-smoke] {error}");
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

  let mut slot = vst3::prepare_runtime_slot(
    &plugin_path,
    None,
    sample_rate as f64,
    vst3::DEFAULT_MAX_BLOCK_SIZE,
  )?;

  let mut rendered = vec![0.0_f32; total_frames * 2];
  let mut peak_level = 0.0_f32;
  let mut frame_cursor = 0usize;

  while frame_cursor < total_frames {
    let frames_this_block = (total_frames - frame_cursor).min(block_size);
    let input_block = build_test_input_block(sample_rate as f32, frame_cursor, frames_this_block);
    let output_block = &mut rendered[frame_cursor * 2..(frame_cursor + frames_this_block) * 2];
    slot.render_into_with_input(Some(&input_block), output_block, frames_this_block)?;

    for frame in output_block.chunks_exact(2) {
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

fn build_test_input_block(sample_rate: f32, frame_offset: usize, frames: usize) -> Vec<f32> {
  let mut input = vec![0.0_f32; frames * 2];
  for frame_index in 0..frames {
    let sample_index = frame_offset + frame_index;
    let time = sample_index as f32 / sample_rate;
    let left = (2.0 * PI * 220.0 * time).sin() * 0.2;
    let right = (2.0 * PI * 330.0 * time).sin() * 0.2;
    let output_index = frame_index * 2;
    input[output_index] = left;
    input[output_index + 1] = right;
  }
  input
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
  eprintln!("  cargo run --bin vst3-effect-smoke -- <plugin-path> <output-wav>");
}