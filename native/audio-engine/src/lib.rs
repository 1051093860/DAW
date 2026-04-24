use napi::bindgen_prelude::Result;
use napi_derive::napi;
use rustysynth::SoundFont;
use std::collections::HashMap;
use std::fs::File;
use std::io::BufReader;
use std::sync::{
  atomic::{AtomicBool, AtomicU64, Ordering},
  Arc, Mutex,
};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use crossbeam::channel::TryRecvError;
use runtime_graph::{
  InstrumentLane, RuntimeChannelLayout, RuntimeEdge, RuntimeEdgeKey, RuntimeGraphPatch,
  RuntimeCurveParameter, RuntimeCurveValueWrite, RuntimeGraphPlan, RuntimeMixerUpdate,
  RuntimeNode, RuntimeNodeKind, RuntimeSlot, RuntimeSlotAudioWrite, RuntimeSlotDirection,
  RuntimeSlotSignalType,
};

mod synth;
mod runtime_graph;
mod vst3;
use synth::{EngineCommand, SamplerEngine};

const VST3_MAX_BLOCK_SIZE: usize = vst3::DEFAULT_MAX_BLOCK_SIZE;

#[napi(object)]
pub struct SoundFontPresetDefinition {
  pub name: String,
  pub bank: u32,
  pub preset: u32,
}

#[napi(object)]
pub struct PluginInspection {
  pub plugin_format: String,
  pub architecture: String,
  pub entry_point: Option<String>,
  pub valid: bool,
  pub error: Option<String>,
}

#[napi(object)]
pub struct Vst3ParameterDefinition {
  pub id: u32,
  pub title: String,
  pub units: String,
  pub step_count: i32,
  pub default_normalized_value: f64,
  pub flags: i32,
}

#[napi(object)]
pub struct EngineOperationResult {
  pub ok: bool,
  pub error: Option<String>,
}

#[napi(object)]
pub struct RuntimeGraphNodeDefinition {
  pub id: String,
  pub name: String,
  pub kind: String,
  pub inputs: Vec<String>,
  pub outputs: Vec<String>,
}

#[napi(object)]
pub struct RuntimeGraphSlotDefinition {
  pub id: String,
  pub owner_node_id: String,
  pub direction: String,
  pub signal_type: String,
  pub channel_layout: Option<String>,
}

#[napi(object)]
pub struct RuntimeGraphEdgeDefinition {
  pub from_slot_id: String,
  pub to_slot_id: String,
  pub signal_type: String,
  pub gain_db: Option<f64>,
  pub is_enabled: Option<bool>,
}

#[napi(object)]
pub struct RuntimeGraphInstrumentLaneDefinition {
  pub id: String,
  pub order: u32,
  pub instrument_node_id: String,
  pub note_input_slot_id: String,
  pub audio_output_slot_id: String,
}

#[napi(object)]
pub struct RuntimeGraphPlanDefinition {
  pub nodes: Vec<RuntimeGraphNodeDefinition>,
  pub slots: Vec<RuntimeGraphSlotDefinition>,
  pub edges: Vec<RuntimeGraphEdgeDefinition>,
  pub instrument_lanes: Vec<RuntimeGraphInstrumentLaneDefinition>,
}

#[napi(object)]
pub struct RuntimeGraphMixerUpdateDefinition {
  pub node_id: String,
  pub volume_db: Option<f64>,
  pub pan: Option<f64>,
  pub is_muted: Option<bool>,
}

#[napi(object)]
pub struct RuntimeGraphEdgeKeyDefinition {
  pub from_slot_id: String,
  pub to_slot_id: String,
  pub signal_type: String,
}

#[napi(object)]
pub struct RuntimeGraphPatchDefinition {
  pub mixer_updates: Vec<RuntimeGraphMixerUpdateDefinition>,
  pub upsert_edges: Vec<RuntimeGraphEdgeDefinition>,
  pub remove_edges: Vec<RuntimeGraphEdgeKeyDefinition>,
}

#[napi(object)]
pub struct RuntimeBatchNoteEventDefinition {
  pub sample_pos: i64,
  pub lane_id: String,
  pub pitch: u32,
  pub vel: u32,
  pub note_on: bool,
}

#[napi(object)]
pub struct RuntimeSlotAudioWriteDefinition {
  pub slot_id: String,
  pub samples: Vec<f64>,
  pub sample_pos: Option<i64>,
}

#[napi(object)]
pub struct RuntimeCurveValueWriteDefinition {
  pub target_id: String,
  pub parameter: String,
  pub value: f64,
  pub sample_pos: Option<i64>,
  pub ramp_duration_samples: Option<i64>,
}

#[napi(object)]
pub struct RuntimeSchedulerBatchDefinition {
  pub note_events: Vec<RuntimeBatchNoteEventDefinition>,
  pub curve_value_writes: Vec<RuntimeCurveValueWriteDefinition>,
  pub slot_audio_writes: Vec<RuntimeSlotAudioWriteDefinition>,
}

#[napi(object)]
pub struct GraphNodeRuntimeState {
  pub target_id: String,
  pub plugin_path: Option<String>,
  pub plugin_format: Option<String>,
  pub plugin_storage: Option<String>,
  pub configured: bool,
  pub valid: bool,
  pub error: Option<String>,
}

#[derive(Clone)]
struct Vst3RuntimeSlot {
  plugin_path: Option<String>,
  plugin_format: Option<String>,
  plugin_storage: Option<String>,
  configured: bool,
  valid: bool,
  error: Option<String>,
}

#[napi(object)]
pub struct Vst3RuntimeState {
  pub instrument_id: String,
  pub plugin_path: Option<String>,
  pub plugin_format: Option<String>,
  pub plugin_storage: Option<String>,
  pub configured: bool,
  pub valid: bool,
  pub error: Option<String>,
}

#[napi]
pub fn list_sound_font_presets(sound_font_path: String) -> Result<Vec<SoundFontPresetDefinition>> {
  let file = File::open(&sound_font_path)
    .map_err(|error| napi::Error::from_reason(format!("Failed to open SoundFont: {error}")))?;
  let mut reader = BufReader::new(file);
  let sound_font = SoundFont::new(&mut reader)
    .map_err(|error| napi::Error::from_reason(format!("Failed to parse SoundFont: {error}")))?;

  let mut presets = sound_font
    .get_presets()
    .iter()
    .map(|preset| SoundFontPresetDefinition {
      name: preset.get_name().to_string(),
      bank: preset.get_bank_number() as u32,
      preset: preset.get_patch_number() as u32,
    })
    .collect::<Vec<_>>();

  presets.sort_by(|left, right| {
    left
      .bank
      .cmp(&right.bank)
      .then(left.preset.cmp(&right.preset))
      .then(left.name.cmp(&right.name))
  });

  Ok(presets)
}

#[napi]
pub fn inspect_plugin(plugin_path: String) -> Result<PluginInspection> {
  let inspection = vst3::inspect_plugin(&plugin_path);
  Ok(PluginInspection {
    plugin_format: inspection.plugin_format,
    architecture: inspection.architecture,
    entry_point: inspection.entry_point,
    valid: inspection.valid,
    error: inspection.error,
  })
}

#[napi]
pub fn list_vst3_parameters(plugin_path: String) -> Result<Vec<Vst3ParameterDefinition>> {
  let report = vst3::probe_plugin(&plugin_path)
    .map_err(|error| napi::Error::from_reason(format!("Failed to probe VST3 parameters: {error}")))?;

  Ok(report
    .parameters
    .into_iter()
    .map(|parameter| Vst3ParameterDefinition {
      id: parameter.id,
      title: parameter.title,
      units: parameter.units,
      step_count: parameter.step_count,
      default_normalized_value: parameter.default_normalized_value,
      flags: parameter.flags,
    })
    .collect())
}

#[derive(Clone)]
struct ScheduledEvent {
  sample_pos: u64,
  instrument_id: String,
  pitch: u8,
  vel: u8,
  note_on: bool,
}

#[derive(Clone)]
struct ScheduledCurveWrite {
  sample_pos: u64,
  write: RuntimeCurveValueWrite,
}

#[derive(Clone)]
struct ScheduledSlotAudioWrite {
  sample_pos: u64,
  write: RuntimeSlotAudioWrite,
}

#[napi]
pub struct AudioEngine {
  #[allow(dead_code)]
  stream: Arc<cpal::Stream>,
  sample_rate: f64,
  is_playing: Arc<AtomicBool>,
  playhead_sample: Arc<AtomicU64>,
  #[allow(dead_code)]
  param_slots: Arc<Vec<atomic_float::AtomicF32>>,
  event_tx: crossbeam::channel::Sender<ScheduledEvent>,
  command_tx: crossbeam::channel::Sender<EngineCommand>,
  vst3_runtime_states: Arc<Mutex<HashMap<String, Vst3RuntimeSlot>>>,
}

#[napi]
impl AudioEngine {
  #[napi(factory)]
  pub fn create() -> napi::Result<Self> {
    let host = cpal::default_host();
    let device = host
      .default_output_device()
      .ok_or_else(|| napi::Error::from_reason("No output device"))?;
    let config = device
      .default_output_config()
      .map_err(|e| napi::Error::from_reason(e.to_string()))?;
    let sample_rate = config.sample_rate().0;

    let is_playing = Arc::new(AtomicBool::new(false));
    let playhead_sample = Arc::new(AtomicU64::new(0));
    let param_slots: Arc<Vec<atomic_float::AtomicF32>> = Arc::new(
      (0..256)
        .map(|_| atomic_float::AtomicF32::new(0.0))
        .collect(),
    );

    let (event_tx, event_rx) = crossbeam::channel::bounded::<ScheduledEvent>(4096);
    let (command_tx, command_rx) = crossbeam::channel::bounded::<EngineCommand>(1024);
    let vst3_runtime_states = Arc::new(Mutex::new(HashMap::new()));

    let mut synth = SamplerEngine::new(sample_rate)
      .map_err(|error| napi::Error::from_reason(error.to_string()))?;
    let mut pending_events: Vec<ScheduledEvent> = Vec::new();
    let mut pending_curve_writes: Vec<ScheduledCurveWrite> = Vec::new();
    let mut pending_slot_audio_writes: Vec<ScheduledSlotAudioWrite> = Vec::new();

    let is_playing_rt = Arc::clone(&is_playing);
    let playhead_rt = Arc::clone(&playhead_sample);

    let stream = device
      .build_output_stream(
        &config.into(),
        move |data: &mut [f32], _| {
          render_audio(
            data,
            &is_playing_rt,
            &playhead_rt,
            &event_rx,
            &command_rx,
            &mut pending_events,
            &mut pending_curve_writes,
            &mut pending_slot_audio_writes,
            &mut synth,
          );
        },
        |e| eprintln!("Audio error: {e}"),
        None,
      )
      .map_err(|e| napi::Error::from_reason(e.to_string()))?;

    stream
      .play()
      .map_err(|e| napi::Error::from_reason(e.to_string()))?;

    Ok(Self {
      stream: Arc::new(stream),
      sample_rate: sample_rate as f64,
      is_playing,
      playhead_sample,
      param_slots,
      event_tx,
      command_tx,
      vst3_runtime_states,
    })
  }

  #[napi]
  pub fn play(&self) {
    self.is_playing.store(true, Ordering::Relaxed);
  }

  #[napi]
  pub fn stop(&self) {
    self.is_playing.store(false, Ordering::Relaxed);
    self.playhead_sample.store(0, Ordering::Relaxed);
  }

  #[napi]
  pub fn get_playhead_sample(&self) -> u32 {
    self.playhead_sample.load(Ordering::Relaxed) as u32
  }

  #[napi]
  pub fn set_parameter(&self, slot: u32, value: f64) {
    if let Some(p) = self.param_slots.get(slot as usize) {
      p.store(value as f32, Ordering::Relaxed);
    }
  }

  #[napi]
  pub fn configure_sampler(
    &self,
    instrument_id: String,
    sound_font_path: Option<String>,
    bank: u32,
    preset: u32,
    gain_db: f64,
  ) {
    let _ = self.command_tx.try_send(EngineCommand::ConfigureSampler {
      instrument_id,
      sound_font_path,
      bank: bank as u16,
      preset: preset as u16,
      gain_db: gain_db as f32,
    });
  }

  #[napi]
  pub fn configure_vst3(
    &self,
    instrument_id: String,
    plugin_path: Option<String>,
    plugin_storage: Option<String>,
  ) -> Result<Vst3RuntimeState> {
    let mut prepared_slot = None;
    let runtime_slot = if let Some(path) = plugin_path.as_ref().map(|value| value.trim()).filter(|value| !value.is_empty()) {
      let inspection = inspect_plugin(path.to_string())?;
      let inspection_valid = inspection.valid && inspection.plugin_format == "vst3" && inspection.architecture == "x64";

      if inspection_valid {
        match vst3::prepare_runtime_slot(
          path,
          plugin_storage.clone(),
          self.sample_rate,
          VST3_MAX_BLOCK_SIZE,
        ) {
          Ok(slot) => {
            prepared_slot = Some(slot);
            Vst3RuntimeSlot {
              plugin_path: Some(path.to_string()),
              plugin_format: Some(inspection.plugin_format),
              plugin_storage: plugin_storage.as_ref().map(|value| value.to_string()),
              configured: true,
              valid: true,
              error: None,
            }
          }
          Err(error) => Vst3RuntimeSlot {
            plugin_path: Some(path.to_string()),
            plugin_format: Some("vst3".to_string()),
            plugin_storage: plugin_storage.as_ref().map(|value| value.to_string()),
            configured: false,
            valid: false,
            error: Some(error),
          },
        }
      } else {
        Vst3RuntimeSlot {
          plugin_path: Some(path.to_string()),
          plugin_format: Some(inspection.plugin_format),
          plugin_storage: plugin_storage.as_ref().map(|value| value.to_string()),
          configured: false,
          valid: false,
          error: inspection.error,
        }
      }
    } else {
      Vst3RuntimeSlot {
        plugin_path: None,
        plugin_format: Some("vst3".to_string()),
        plugin_storage: plugin_storage.as_ref().map(|value| value.to_string()),
        configured: false,
        valid: false,
        error: None,
      }
    };

    {
      let mut states = self
        .vst3_runtime_states
        .lock()
        .map_err(|_| napi::Error::from_reason("Failed to lock VST3 runtime state store."))?;
      states.insert(instrument_id.clone(), runtime_slot.clone());
    }

    let _ = self.command_tx.try_send(EngineCommand::ConfigureVst3 {
      instrument_id: instrument_id.clone(),
      slot: prepared_slot,
    });

    Ok(to_vst3_runtime_state(&instrument_id, &runtime_slot))
  }

  #[napi]
  pub fn apply_runtime_graph(&self, plan: RuntimeGraphPlanDefinition) -> Result<EngineOperationResult> {
    let graph_plan = parse_runtime_graph_plan(plan)?;
    self
      .command_tx
      .try_send(EngineCommand::ApplyRuntimeGraph { plan: graph_plan })
      .map_err(|error| napi::Error::from_reason(format!("Failed to queue runtime graph plan: {error}")))?;

    Ok(EngineOperationResult { ok: true, error: None })
  }

  #[napi]
  pub fn apply_runtime_graph_patch(&self, patch: RuntimeGraphPatchDefinition) -> Result<EngineOperationResult> {
    let graph_patch = parse_runtime_graph_patch(patch)?;
    self
      .command_tx
      .try_send(EngineCommand::ApplyRuntimeGraphPatch { patch: graph_patch })
      .map_err(|error| napi::Error::from_reason(format!("Failed to queue runtime graph patch: {error}")))?;

    Ok(EngineOperationResult { ok: true, error: None })
  }

  #[napi]
  pub fn update_mixer_node(
    &self,
    node_id: String,
    volume_db: Option<f64>,
    pan: Option<f64>,
    is_muted: Option<bool>,
  ) -> Result<EngineOperationResult> {
    self
      .command_tx
      .try_send(EngineCommand::ApplyRuntimeGraphPatch {
        patch: RuntimeGraphPatch {
          mixer_updates: vec![RuntimeMixerUpdate {
            node_id,
            volume_db: volume_db.map(|value| value as f32),
            pan: pan.map(|value| value as f32),
            is_muted,
          }],
          upsert_edges: Vec::new(),
          remove_edges: Vec::new(),
        },
      })
      .map_err(|error| napi::Error::from_reason(format!("Failed to queue mixer update: {error}")))?;

    Ok(EngineOperationResult { ok: true, error: None })
  }

  #[napi]
  pub fn apply_scheduler_batch(&self, batch: RuntimeSchedulerBatchDefinition) -> Result<EngineOperationResult> {
    let note_events = batch
      .note_events
      .into_iter()
      .map(|event| ScheduledEvent {
        sample_pos: event.sample_pos.max(0) as u64,
        instrument_id: event.lane_id,
        pitch: event.pitch as u8,
        vel: event.vel as u8,
        note_on: event.note_on,
      })
      .collect::<Vec<_>>();

    let curve_value_writes = batch
      .curve_value_writes
      .into_iter()
      .map(|write| {
        Ok(RuntimeCurveValueWrite {
          target_id: write.target_id,
          parameter: parse_runtime_curve_parameter(&write.parameter)?,
          value: write.value as f32,
          sample_offset: write.sample_pos.unwrap_or(0).max(0) as i32,
          ramp_duration_samples: write.ramp_duration_samples.unwrap_or(0).max(0) as i32,
        })
      })
      .collect::<Result<Vec<_>>>()?;

    let slot_audio_writes = batch
      .slot_audio_writes
      .into_iter()
      .map(|write| RuntimeSlotAudioWrite {
        slot_id: write.slot_id,
        samples: write.samples.into_iter().map(|value| value as f32).collect(),
        sample_offset: write.sample_pos.unwrap_or(0).max(0) as i32,
      })
      .collect::<Vec<_>>();

    self
      .command_tx
      .try_send(EngineCommand::ApplySchedulerBatch {
        note_events,
        curve_value_writes,
        slot_audio_writes,
      })
      .map_err(|error| napi::Error::from_reason(format!("Failed to queue scheduler batch: {error}")))?;

    Ok(EngineOperationResult { ok: true, error: None })
  }

  #[napi]
  pub fn configure_effect_vst3(
    &self,
    node_id: String,
    plugin_path: Option<String>,
    plugin_storage: Option<String>,
  ) -> Result<GraphNodeRuntimeState> {
    let mut prepared_slot = None;
    let runtime_slot = build_vst3_runtime_slot(
      plugin_path.clone(),
      plugin_storage.clone(),
      self.sample_rate,
      &mut prepared_slot,
    )?;

    {
      let mut states = self
        .vst3_runtime_states
        .lock()
        .map_err(|_| napi::Error::from_reason("Failed to lock VST3 runtime state store."))?;
      states.insert(node_id.clone(), runtime_slot.clone());
    }

    let _ = self.command_tx.try_send(EngineCommand::ConfigureEffectVst3 {
      node_id: node_id.clone(),
      slot: prepared_slot,
    });

    Ok(to_graph_node_runtime_state(&node_id, &runtime_slot))
  }

  #[napi]
  pub fn get_graph_node_vst3_state(&self, node_id: String) -> Result<GraphNodeRuntimeState> {
    let states = self
      .vst3_runtime_states
      .lock()
      .map_err(|_| napi::Error::from_reason("Failed to lock VST3 runtime state store."))?;

    let state = states.get(&node_id).cloned().unwrap_or(Vst3RuntimeSlot {
      plugin_path: None,
      plugin_format: Some("vst3".to_string()),
      plugin_storage: None,
      configured: false,
      valid: false,
      error: None,
    });

    Ok(to_graph_node_runtime_state(&node_id, &state))
  }

  #[napi]
  pub fn get_vst3_state(&self, instrument_id: String) -> Result<Vst3RuntimeState> {
    let states = self
      .vst3_runtime_states
      .lock()
      .map_err(|_| napi::Error::from_reason("Failed to lock VST3 runtime state store."))?;

    let state = states.get(&instrument_id).cloned().unwrap_or(Vst3RuntimeSlot {
      plugin_path: None,
      plugin_format: Some("vst3".to_string()),
      plugin_storage: None,
      configured: false,
      valid: false,
      error: None,
    });

    Ok(to_vst3_runtime_state(&instrument_id, &state))
  }

  #[napi]
  pub fn schedule_note(&self, sample_pos: i64, instrument_id: String, pitch: u32, vel: u32, note_on: bool) {
    let _ = self.event_tx.try_send(ScheduledEvent {
      sample_pos: sample_pos as u64,
      instrument_id,
      pitch: pitch as u8,
      vel: vel as u8,
      note_on,
    });
  }
}

fn render_audio(
  output: &mut [f32],
  is_playing: &AtomicBool,
  playhead: &AtomicU64,
  events: &crossbeam::channel::Receiver<ScheduledEvent>,
  commands: &crossbeam::channel::Receiver<EngineCommand>,
  pending_events: &mut Vec<ScheduledEvent>,
  pending_curve_writes: &mut Vec<ScheduledCurveWrite>,
  pending_slot_audio_writes: &mut Vec<ScheduledSlotAudioWrite>,
  synth: &mut SamplerEngine,
) {
  let frames = output.len() / 2; // stereo

  while let Ok(command) = commands.try_recv() {
    match command {
      EngineCommand::ApplySchedulerBatch {
        note_events,
        curve_value_writes,
        slot_audio_writes,
      } => {
        pending_events.extend(note_events);
        pending_curve_writes.extend(curve_value_writes.into_iter().map(|write| ScheduledCurveWrite {
          sample_pos: write.sample_offset.max(0) as u64,
          write,
        }));
        pending_slot_audio_writes.extend(slot_audio_writes.into_iter().map(|write| ScheduledSlotAudioWrite {
          sample_pos: write.sample_offset.max(0) as u64,
          write,
        }));
      }
      other => synth.handle_command(other),
    }
  }

  if !is_playing.load(Ordering::Relaxed) {
    output.fill(0.0);
    return;
  }

  let current_sample = playhead.load(Ordering::Relaxed);
  let buffer_end_sample = current_sample + frames as u64;

  // Fetch events in current buffer range without dropping future events.
  let mut still_pending = Vec::new();
  for event in pending_events.drain(..) {
    if event.sample_pos >= buffer_end_sample {
      still_pending.push(event);
      continue;
    }

    let sample_offset = event.sample_pos.saturating_sub(current_sample) as i32;
    synth.handle_event_at_offset(&event, sample_offset);
  }
  *pending_events = still_pending;

  let mut still_pending_curve_writes = Vec::new();
  for scheduled in pending_curve_writes.drain(..) {
    if scheduled.sample_pos >= buffer_end_sample {
      still_pending_curve_writes.push(scheduled);
      continue;
    }

    let mut write = scheduled.write;
    write.sample_offset = scheduled.sample_pos.saturating_sub(current_sample) as i32;
    if let Err(error) = synth.apply_curve_value_write(write) {
      eprintln!("[audio-engine] Failed to apply scheduled curve value write: {error}");
    }
  }
  *pending_curve_writes = still_pending_curve_writes;

  let mut still_pending_slot_writes = Vec::new();
  for scheduled in pending_slot_audio_writes.drain(..) {
    if scheduled.sample_pos >= buffer_end_sample {
      still_pending_slot_writes.push(scheduled);
      continue;
    }

    let mut write = scheduled.write;
    write.sample_offset = scheduled.sample_pos.saturating_sub(current_sample) as i32;
    if let Err(error) = synth.queue_slot_audio_write(write) {
      eprintln!("[audio-engine] Failed to queue scheduled slot audio write: {error}");
    }
  }
  *pending_slot_audio_writes = still_pending_slot_writes;

  loop {
    let event = match events.try_recv() {
      Ok(event) => event,
      Err(TryRecvError::Empty) | Err(TryRecvError::Disconnected) => break,
    };

    if event.sample_pos >= buffer_end_sample {
      pending_events.push(event);
      continue;
    }

    let sample_offset = event.sample_pos.saturating_sub(current_sample) as i32;
    synth.handle_event_at_offset(&event, sample_offset);
  }

  // Render sampler bank.
  synth.render(output, frames);

  // Update playhead
  playhead.fetch_add(frames as u64, Ordering::Release);
}

fn to_vst3_runtime_state(instrument_id: &str, slot: &Vst3RuntimeSlot) -> Vst3RuntimeState {
  Vst3RuntimeState {
    instrument_id: instrument_id.to_string(),
    plugin_path: slot.plugin_path.clone(),
    plugin_format: slot.plugin_format.clone(),
    plugin_storage: slot.plugin_storage.clone(),
    configured: slot.configured,
    valid: slot.valid,
    error: slot.error.clone(),
  }
}

fn to_graph_node_runtime_state(target_id: &str, slot: &Vst3RuntimeSlot) -> GraphNodeRuntimeState {
  GraphNodeRuntimeState {
    target_id: target_id.to_string(),
    plugin_path: slot.plugin_path.clone(),
    plugin_format: slot.plugin_format.clone(),
    plugin_storage: slot.plugin_storage.clone(),
    configured: slot.configured,
    valid: slot.valid,
    error: slot.error.clone(),
  }
}

fn build_vst3_runtime_slot(
  plugin_path: Option<String>,
  plugin_storage: Option<String>,
  sample_rate: f64,
  prepared_slot: &mut Option<vst3::PreparedVst3Slot>,
) -> Result<Vst3RuntimeSlot> {
  let runtime_slot = if let Some(path) = plugin_path.as_ref().map(|value| value.trim()).filter(|value| !value.is_empty()) {
    let inspection = inspect_plugin(path.to_string())?;
    let inspection_valid = inspection.valid && inspection.plugin_format == "vst3" && inspection.architecture == "x64";

    if inspection_valid {
      match vst3::prepare_runtime_slot(
        path,
        plugin_storage.clone(),
        sample_rate,
        VST3_MAX_BLOCK_SIZE,
      ) {
        Ok(slot) => {
          *prepared_slot = Some(slot);
          Vst3RuntimeSlot {
            plugin_path: Some(path.to_string()),
            plugin_format: Some(inspection.plugin_format),
            plugin_storage: plugin_storage.as_ref().map(|value| value.to_string()),
            configured: true,
            valid: true,
            error: None,
          }
        }
        Err(error) => Vst3RuntimeSlot {
          plugin_path: Some(path.to_string()),
          plugin_format: Some("vst3".to_string()),
          plugin_storage: plugin_storage.as_ref().map(|value| value.to_string()),
          configured: false,
          valid: false,
          error: Some(error),
        },
      }
    } else {
      Vst3RuntimeSlot {
        plugin_path: Some(path.to_string()),
        plugin_format: Some(inspection.plugin_format),
        plugin_storage: plugin_storage.as_ref().map(|value| value.to_string()),
        configured: false,
        valid: false,
        error: inspection.error,
      }
    }
  } else {
    Vst3RuntimeSlot {
      plugin_path: None,
      plugin_format: Some("vst3".to_string()),
      plugin_storage: plugin_storage.as_ref().map(|value| value.to_string()),
      configured: false,
      valid: false,
      error: None,
    }
  };

  Ok(runtime_slot)
}

fn parse_runtime_graph_plan(plan: RuntimeGraphPlanDefinition) -> Result<RuntimeGraphPlan> {
  let nodes = plan
    .nodes
    .into_iter()
    .map(|node| {
      Ok(RuntimeNode {
        id: node.id,
        name: node.name,
        kind: parse_runtime_node_kind(&node.kind)?,
        inputs: node.inputs,
        outputs: node.outputs,
      })
    })
    .collect::<Result<Vec<_>>>()?;

  let slots = plan
    .slots
    .into_iter()
    .map(|slot| {
      Ok(RuntimeSlot {
        id: slot.id,
        owner_node_id: slot.owner_node_id,
        direction: parse_runtime_slot_direction(&slot.direction)?,
        signal_type: parse_runtime_signal_type(&slot.signal_type)?,
        channel_layout: slot
          .channel_layout
          .as_deref()
          .map(parse_runtime_channel_layout)
          .transpose()?,
      })
    })
    .collect::<Result<Vec<_>>>()?;

  let edges = plan
    .edges
    .into_iter()
    .map(|edge| {
      Ok(RuntimeEdge {
        from_slot_id: edge.from_slot_id,
        to_slot_id: edge.to_slot_id,
        signal_type: parse_runtime_signal_type(&edge.signal_type)?,
        gain_db: edge.gain_db.unwrap_or(0.0) as f32,
        is_enabled: edge.is_enabled.unwrap_or(true),
      })
    })
    .collect::<Result<Vec<_>>>()?;

  let instrument_lanes = plan
    .instrument_lanes
    .into_iter()
    .map(|lane| InstrumentLane {
      id: lane.id,
      order: lane.order as usize,
      instrument_node_id: lane.instrument_node_id,
      note_input_slot_id: lane.note_input_slot_id,
      audio_output_slot_id: lane.audio_output_slot_id,
    })
    .collect::<Vec<_>>();

  Ok(RuntimeGraphPlan {
    nodes,
    slots,
    edges,
    instrument_lanes,
  })
}

fn parse_runtime_graph_patch(patch: RuntimeGraphPatchDefinition) -> Result<RuntimeGraphPatch> {
  let mixer_updates = patch
    .mixer_updates
    .into_iter()
    .map(|update| RuntimeMixerUpdate {
      node_id: update.node_id,
      volume_db: update.volume_db.map(|value| value as f32),
      pan: update.pan.map(|value| value as f32),
      is_muted: update.is_muted,
    })
    .collect::<Vec<_>>();

  let upsert_edges = patch
    .upsert_edges
    .into_iter()
    .map(|edge| {
      Ok(RuntimeEdge {
        from_slot_id: edge.from_slot_id,
        to_slot_id: edge.to_slot_id,
        signal_type: parse_runtime_signal_type(&edge.signal_type)?,
        gain_db: edge.gain_db.unwrap_or(0.0) as f32,
        is_enabled: edge.is_enabled.unwrap_or(true),
      })
    })
    .collect::<Result<Vec<_>>>()?;

  let remove_edges = patch
    .remove_edges
    .into_iter()
    .map(|edge| {
      Ok(RuntimeEdgeKey {
        from_slot_id: edge.from_slot_id,
        to_slot_id: edge.to_slot_id,
        signal_type: parse_runtime_signal_type(&edge.signal_type)?,
      })
    })
    .collect::<Result<Vec<_>>>()?;

  Ok(RuntimeGraphPatch {
    mixer_updates,
    upsert_edges,
    remove_edges,
  })
}

fn parse_runtime_node_kind(value: &str) -> Result<RuntimeNodeKind> {
  match value {
    "strudel-source" => Ok(RuntimeNodeKind::StrudelSource),
    "instrument-device" => Ok(RuntimeNodeKind::InstrumentDevice),
    "effect-device" => Ok(RuntimeNodeKind::EffectDevice),
    "mixer-device" => Ok(RuntimeNodeKind::MixerDevice),
    "audio-output-device" => Ok(RuntimeNodeKind::AudioOutputDevice),
    "midi-output-device" => Ok(RuntimeNodeKind::MidiOutputDevice),
    _ => Err(napi::Error::from_reason(format!("Unsupported runtime node kind: {value}"))),
  }
}

fn parse_runtime_slot_direction(value: &str) -> Result<RuntimeSlotDirection> {
  match value {
    "input" => Ok(RuntimeSlotDirection::Input),
    "output" => Ok(RuntimeSlotDirection::Output),
    _ => Err(napi::Error::from_reason(format!("Unsupported slot direction: {value}"))),
  }
}

fn parse_runtime_signal_type(value: &str) -> Result<RuntimeSlotSignalType> {
  match value {
    "note-stream" => Ok(RuntimeSlotSignalType::NoteStream),
    "curve-value" => Ok(RuntimeSlotSignalType::CurveValue),
    "audio-stream" => Ok(RuntimeSlotSignalType::AudioStream),
    "midi-stream" => Ok(RuntimeSlotSignalType::MidiStream),
    "transport-sync" => Ok(RuntimeSlotSignalType::TransportSync),
    "trigger-stream" => Ok(RuntimeSlotSignalType::TriggerStream),
    _ => Err(napi::Error::from_reason(format!("Unsupported slot signal type: {value}"))),
  }
}

fn parse_runtime_channel_layout(value: &str) -> Result<RuntimeChannelLayout> {
  match value {
    "mono" => Ok(RuntimeChannelLayout::Mono),
    "stereo" => Ok(RuntimeChannelLayout::Stereo),
    _ => Err(napi::Error::from_reason(format!("Unsupported channel layout: {value}"))),
  }
}

fn parse_runtime_curve_parameter(value: &str) -> Result<RuntimeCurveParameter> {
  match value {
    "mixer-volume-db" => Ok(RuntimeCurveParameter::MixerVolumeDb),
    "mixer-pan" => Ok(RuntimeCurveParameter::MixerPan),
    _ => {
      if let Some(parameter_id) = value
        .strip_prefix("vst3-param:")
        .or_else(|| value.strip_prefix("vst3-parameter:"))
      {
        let parameter_id = parameter_id.parse::<u32>().map_err(|error| {
          napi::Error::from_reason(format!("Invalid VST3 parameter id in curve parameter target {value}: {error}"))
        })?;
        Ok(RuntimeCurveParameter::Vst3Parameter(parameter_id))
      } else {
        Err(napi::Error::from_reason(format!("Unsupported curve parameter target: {value}")))
      }
    }
  }
}
