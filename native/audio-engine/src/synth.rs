#![allow(dead_code)]

use crate::{runtime_graph::{RuntimeCurveValueWrite, RuntimeGraph, RuntimeGraphPatch, RuntimeGraphPlan, RuntimeSlotAudioWrite}, vst3::PreparedVst3Slot, ScheduledEvent};
use rustysynth::SynthesizerSettings;

pub enum EngineCommand {
  ConfigureSampler {
    instrument_id: String,
    sound_font_path: Option<String>,
    bank: u16,
    preset: u16,
    gain_db: f32,
  },
  ConfigureVst3 {
    instrument_id: String,
    slot: Option<PreparedVst3Slot>,
  },
  ConfigureEffectVst3 {
    node_id: String,
    slot: Option<PreparedVst3Slot>,
  },
  ApplyRuntimeGraph {
    plan: RuntimeGraphPlan,
  },
  ApplyRuntimeGraphPatch {
    patch: RuntimeGraphPatch,
  },
  ApplySchedulerBatch {
    note_events: Vec<ScheduledEvent>,
    curve_value_writes: Vec<RuntimeCurveValueWrite>,
    slot_audio_writes: Vec<RuntimeSlotAudioWrite>,
  },
}

pub struct SamplerEngine {
  graph: RuntimeGraph,
}

impl SamplerEngine {
  pub fn new(sample_rate: u32) -> Result<Self, rustysynth::SynthesizerError> {
    let sample_rate = sample_rate as i32;
    let settings = SynthesizerSettings::new(sample_rate);
    drop(settings);

    Ok(Self {
      graph: RuntimeGraph::new(sample_rate as u32),
    })
  }

  pub fn handle_command(&mut self, command: EngineCommand) {
    match command {
      EngineCommand::ConfigureSampler {
        instrument_id,
        sound_font_path,
        bank,
        preset,
        gain_db,
      } => {
        if let Err(error) = self.graph.configure_sampler_lane(
          instrument_id,
          sound_font_path,
          bank,
          preset,
          gain_db,
        ) {
          eprintln!("[audio-engine] Failed to configure sampler lane: {error}");
        }
      }
      EngineCommand::ConfigureVst3 {
        instrument_id,
        slot,
      } => {
        self.graph.configure_vst3_lane(instrument_id, slot);
      }
      EngineCommand::ConfigureEffectVst3 {
        node_id,
        slot,
      } => {
        if let Err(error) = self.graph.configure_vst3_effect(&node_id, slot) {
          eprintln!("[audio-engine] Failed to configure effect node {node_id}: {error}");
        }
      }
      EngineCommand::ApplyRuntimeGraph {
        plan,
      } => {
        if let Err(error) = self.graph.apply_plan(plan) {
          eprintln!("[audio-engine] Failed to apply runtime graph: {error}");
        }
      }
      EngineCommand::ApplyRuntimeGraphPatch {
        patch,
      } => {
        if let Err(error) = self.graph.apply_patch(patch) {
          eprintln!("[audio-engine] Failed to apply runtime graph patch: {error}");
        }
      }
      EngineCommand::ApplySchedulerBatch {
        note_events,
        curve_value_writes,
        slot_audio_writes,
      } => {
        for event in note_events {
          self.handle_event_at_offset(&event, event.sample_pos as i32);
        }

        for write in curve_value_writes {
          if let Err(error) = self.graph.apply_curve_value_write(write) {
            eprintln!("[audio-engine] Failed to apply curve value write: {error}");
          }
        }

        for write in slot_audio_writes {
          if let Err(error) = self.graph.queue_slot_audio_write(write) {
            eprintln!("[audio-engine] Failed to queue slot audio write: {error}");
          }
        }
      }
    }
  }

  pub fn handle_event(&mut self, event: &ScheduledEvent) {
    self.handle_event_at_offset(event, 0);
  }

  pub fn handle_event_at_offset(&mut self, event: &ScheduledEvent, sample_offset: i32) {
    self.graph.queue_note_event_at(
      &event.instrument_id,
      event.pitch,
      event.vel,
      event.note_on,
      sample_offset,
    );
  }

  pub fn apply_curve_value_write(&mut self, write: RuntimeCurveValueWrite) -> Result<(), String> {
    self.graph.apply_curve_value_write(write)
  }

  pub fn queue_slot_audio_write(&mut self, write: RuntimeSlotAudioWrite) -> Result<(), String> {
    self.graph.queue_slot_audio_write(write)
  }

  pub fn render(&mut self, output: &mut [f32], frames: usize) {
    self.graph.render(output, frames);
  }
}
