#[path = "../vst3.rs"]
mod vst3;

use std::process;
use vst3::{probe_plugin, render_test_note_to_wav, RenderTestOptions};

fn main() {
  if let Err(error) = run() {
    eprintln!("[vst3-probe] {error}");
    process::exit(1);
  }
}

fn run() -> Result<(), String> {
  let args = std::env::args().collect::<Vec<_>>();
  if args.len() < 3 {
    print_usage();
    return Err("Missing command arguments.".to_string());
  }

  match args[1].as_str() {
    "inspect" => {
      let report = probe_plugin(&args[2])?;
      println!("bundle: {}", report.bundle_path);
      println!("binary: {}", report.binary_path);
      println!("classes:");
      for class_info in &report.classes {
        println!("  - {} | {} | {}", class_info.cid, class_info.category, class_info.name);
      }

      if let Some(selected) = report.selected_class {
        println!("selected-class: {} | {} | {}", selected.cid, selected.category, selected.name);
      }

      println!("buses:");
      for bus in &report.buses {
        println!(
          "  - {} {} #{} | channels={} | active={} | {}",
          bus.media_type,
          bus.direction,
          bus.index,
          bus.channels,
          bus.active_by_default,
          bus.name
        );
      }

      println!("parameters:");
      for parameter in &report.parameters {
        println!(
          "  - id={} | default={} | steps={} | flags={} | {} [{}]",
          parameter.id,
          parameter.default_normalized_value,
          parameter.step_count,
          parameter.flags,
          parameter.title,
          parameter.units
        );
      }

      println!("program-lists:");
      for program in &report.programs {
        println!("  - id={} | count={} | {}", program.list_id, program.program_count, program.name);
      }

      Ok(())
    }
    "render-note" => {
      if args.len() < 4 {
        print_usage();
        return Err("render-note requires <plugin-path> <output-wav>.".to_string());
      }

      let report = render_test_note_to_wav(RenderTestOptions {
        plugin_path: args[2].clone(),
        output_path: args[3].clone(),
        sample_rate: 48_000.0,
        block_size: 256,
        duration_seconds: 2.0,
        note_pitch: 60,
        note_velocity: 0.8,
      })?;

      println!("rendered: {}", report.output_path);
      println!("duration-seconds: {}", report.duration_seconds);
      println!("sample-rate: {}", report.sample_rate);
      println!("peak-level: {}", report.peak_level);
      Ok(())
    }
    _ => {
      print_usage();
      Err(format!("Unsupported command: {}", args[1]))
    }
  }
}

fn print_usage() {
  eprintln!("Usage:");
  eprintln!("  cargo run --bin vst3-probe -- inspect <plugin-path>");
  eprintln!("  cargo run --bin vst3-probe -- render-note <plugin-path> <output-wav>");
}