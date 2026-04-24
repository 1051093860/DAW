#![allow(dead_code)]

use crate::vst3::PreparedVst3Slot;
use rustysynth::{SoundFont, Synthesizer, SynthesizerSettings};
use std::collections::{HashMap, VecDeque};
use std::f32::consts::FRAC_PI_4;
use std::fs::File;
use std::io::BufReader;
use std::sync::Arc;

const STRUDEL_SOURCE_NODE_ID: &str = "system:strudel-source";
const STRUDEL_OUTPUT_SLOT_ID: &str = "system:strudel-source:audio-out";
const MASTER_MIXER_NODE_ID: &str = "system:master-mixer";
const MASTER_MIXER_INPUT_SLOT_ID: &str = "system:master-mixer:audio-in";
const MASTER_MIXER_OUTPUT_SLOT_ID: &str = "system:master-mixer:audio-out";
const AUDIO_OUTPUT_NODE_ID: &str = "system:audio-output";
const AUDIO_OUTPUT_INPUT_SLOT_ID: &str = "system:audio-output:audio-in";

#[derive(Clone)]
pub struct RuntimeGraphPlan {
  pub nodes: Vec<RuntimeNode>,
  pub slots: Vec<RuntimeSlot>,
  pub edges: Vec<RuntimeEdge>,
  pub instrument_lanes: Vec<InstrumentLane>,
}

#[derive(Clone)]
pub struct RuntimeGraphPatch {
  pub mixer_updates: Vec<RuntimeMixerUpdate>,
  pub upsert_edges: Vec<RuntimeEdge>,
  pub remove_edges: Vec<RuntimeEdgeKey>,
}

#[derive(Clone)]
pub struct RuntimeMixerUpdate {
  pub node_id: String,
  pub volume_db: Option<f32>,
  pub pan: Option<f32>,
  pub is_muted: Option<bool>,
}

#[derive(Clone)]
pub struct RuntimeSlotAudioWrite {
  pub slot_id: String,
  pub samples: Vec<f32>,
  pub sample_offset: i32,
}

#[derive(Clone)]
pub struct RuntimeCurveValueWrite {
  pub target_id: String,
  pub parameter: RuntimeCurveParameter,
  pub value: f32,
  pub sample_offset: i32,
  pub ramp_duration_samples: i32,
}

#[derive(Clone)]
struct PendingSlotAudioWrite {
  slot_id: String,
  samples: Vec<f32>,
  sample_offset: i32,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum RuntimeCurveParameter {
  MixerVolumeDb,
  MixerPan,
  Vst3Parameter(u32),
}

#[derive(Clone)]
pub struct RuntimeEdgeKey {
  pub from_slot_id: String,
  pub to_slot_id: String,
  pub signal_type: RuntimeSlotSignalType,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum RuntimeSlotDirection {
  Input,
  Output,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum RuntimeSlotSignalType {
  NoteStream,
  CurveValue,
  AudioStream,
  MidiStream,
  TransportSync,
  TriggerStream,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum RuntimeChannelLayout {
  Mono,
  Stereo,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum RuntimeNodeKind {
  StrudelSource,
  InstrumentDevice,
  EffectDevice,
  MixerDevice,
  AudioOutputDevice,
  MidiOutputDevice,
}

#[derive(Clone)]
pub struct RuntimeSlot {
  pub id: String,
  pub owner_node_id: String,
  pub direction: RuntimeSlotDirection,
  pub signal_type: RuntimeSlotSignalType,
  pub channel_layout: Option<RuntimeChannelLayout>,
}

#[derive(Clone)]
pub struct RuntimeNode {
  pub id: String,
  pub name: String,
  pub kind: RuntimeNodeKind,
  pub inputs: Vec<String>,
  pub outputs: Vec<String>,
}

#[derive(Clone)]
pub struct RuntimeEdge {
  pub from_slot_id: String,
  pub to_slot_id: String,
  pub signal_type: RuntimeSlotSignalType,
  pub gain_db: f32,
  pub is_enabled: bool,
}

#[derive(Clone)]
pub struct InstrumentLane {
  pub id: String,
  pub order: usize,
  pub instrument_node_id: String,
  pub note_input_slot_id: String,
  pub audio_output_slot_id: String,
}

struct SamplerRuntime {
  #[allow(dead_code)]
  sound_font: Arc<SoundFont>,
  synth: Synthesizer,
  gain: f32,
}

#[derive(Clone, Copy)]
struct QueuedNoteEvent {
  pitch: u8,
  velocity: u8,
  note_on: bool,
  sample_offset: i32,
}

enum InstrumentRuntime {
  None,
  Sampler(SamplerRuntime),
  Vst3(PreparedVst3Slot),
}

struct EffectRuntime {
  slot: PreparedVst3Slot,
}

struct MixerRuntime {
  volume_db: f32,
  pan: f32,
  is_muted: bool,
}

#[derive(Clone, Copy)]
struct PendingMixerStateChange {
  sample_offset: i32,
  volume_db: Option<f32>,
  pan: Option<f32>,
  ramp_duration_samples: i32,
}

#[derive(Clone, Copy)]
struct ActiveMixerRamp {
  start_value: f32,
  target_value: f32,
  start_frame: usize,
  end_frame: usize,
}

pub struct RuntimeGraph {
  sample_rate: i32,
  nodes: HashMap<String, RuntimeNode>,
  slots: HashMap<String, RuntimeSlot>,
  edges: Vec<RuntimeEdge>,
  execution_order: Vec<String>,
  instrument_lanes: HashMap<String, InstrumentLane>,
  next_instrument_order: usize,
  instrument_runtimes: HashMap<String, InstrumentRuntime>,
  effect_runtimes: HashMap<String, EffectRuntime>,
  mixer_runtimes: HashMap<String, MixerRuntime>,
  audio_slot_indices: HashMap<String, usize>,
  audio_buffers: Vec<Vec<f32>>,
  pending_note_events: HashMap<String, Vec<QueuedNoteEvent>>,
  pending_curve_value_writes: HashMap<String, Vec<RuntimeCurveValueWrite>>,
  pending_slot_audio_writes: Vec<PendingSlotAudioWrite>,
  scratch_left: Vec<f32>,
  scratch_right: Vec<f32>,
}

impl RuntimeGraph {
  pub fn new(sample_rate: u32) -> Self {
    let mut graph = Self {
      sample_rate: sample_rate as i32,
      nodes: HashMap::new(),
      slots: HashMap::new(),
      edges: Vec::new(),
      execution_order: Vec::new(),
      instrument_lanes: HashMap::new(),
      next_instrument_order: 0,
      instrument_runtimes: HashMap::new(),
      effect_runtimes: HashMap::new(),
      mixer_runtimes: HashMap::new(),
      audio_slot_indices: HashMap::new(),
      audio_buffers: Vec::new(),
      pending_note_events: HashMap::new(),
      pending_curve_value_writes: HashMap::new(),
      pending_slot_audio_writes: Vec::new(),
      scratch_left: Vec::new(),
      scratch_right: Vec::new(),
    };
    graph.initialize_default_graph();
    graph
  }

  pub fn configure_sampler_lane(
    &mut self,
    lane_id: String,
    sound_font_path: Option<String>,
    bank: u16,
    preset: u16,
    gain_db: f32,
  ) -> Result<(), String> {
    let lane = self.ensure_instrument_lane(&lane_id);
    let runtime = match sound_font_path {
      Some(path) => InstrumentRuntime::Sampler(self.load_sampler_runtime(&path, bank, preset, gain_db)?),
      None => InstrumentRuntime::None,
    };
    self.instrument_runtimes.insert(lane.instrument_node_id, runtime);
    Ok(())
  }

  pub fn configure_vst3_lane(&mut self, lane_id: String, slot: Option<PreparedVst3Slot>) {
    let lane = self.ensure_instrument_lane(&lane_id);
    let runtime = match slot {
      Some(slot) => InstrumentRuntime::Vst3(slot),
      None => InstrumentRuntime::None,
    };
    self.instrument_runtimes.insert(lane.instrument_node_id, runtime);
  }

  pub fn configure_vst3_effect(&mut self, node_id: &str, slot: Option<PreparedVst3Slot>) -> Result<(), String> {
    let node = self
      .nodes
      .get(node_id)
      .ok_or_else(|| format!("Unknown effect node: {node_id}"))?;

    if node.kind != RuntimeNodeKind::EffectDevice {
      return Err(format!("Node {node_id} is not an effect-device."));
    }

    match slot {
      Some(slot) => {
        self.effect_runtimes
          .insert(node_id.to_string(), EffectRuntime { slot });
      }
      None => {
        self.effect_runtimes.remove(node_id);
      }
    }

    Ok(())
  }

  pub fn apply_plan(&mut self, plan: RuntimeGraphPlan) -> Result<(), String> {
    let preserved_instrument_runtimes = std::mem::take(&mut self.instrument_runtimes);
    let preserved_effect_runtimes = std::mem::take(&mut self.effect_runtimes);

    self.nodes.clear();
    self.slots.clear();
    self.edges.clear();
    self.execution_order.clear();
    self.instrument_lanes.clear();
    self.next_instrument_order = 0;
    self.mixer_runtimes.clear();
    self.audio_slot_indices.clear();
    self.audio_buffers.clear();

    self.initialize_default_graph();

    for node in plan.nodes {
      self.add_node(node.clone());
      if node.kind == RuntimeNodeKind::MixerDevice {
        self.mixer_runtimes.entry(node.id).or_insert(MixerRuntime {
          volume_db: 0.0,
          pan: 0.0,
          is_muted: false,
        });
      }
    }

    for slot in plan.slots {
      if slot.signal_type == RuntimeSlotSignalType::AudioStream {
        self.add_audio_slot(&slot.id, &slot.owner_node_id, slot.direction);
      } else {
        self.add_slot(slot);
      }
    }

    for edge in plan.edges {
      self.add_edge(edge);
    }

    let mut max_order = 0usize;
    for lane in plan.instrument_lanes {
      max_order = max_order.max(lane.order.saturating_add(1));
      self.instrument_lanes.insert(lane.id.clone(), lane);
    }
    self.next_instrument_order = max_order;

    self.instrument_runtimes = preserved_instrument_runtimes
      .into_iter()
      .filter(|(node_id, _)| self.nodes.contains_key(node_id))
      .collect();
    self.effect_runtimes = preserved_effect_runtimes
      .into_iter()
      .filter(|(node_id, _)| self.nodes.contains_key(node_id))
      .collect();

    self.rebuild_execution_order()?;
    Ok(())
  }

  pub fn apply_patch(&mut self, patch: RuntimeGraphPatch) -> Result<(), String> {
    for update in patch.mixer_updates {
      self.update_mixer(&update)?;
    }

    let mut edges_changed = false;
    for edge_key in patch.remove_edges {
      edges_changed |= self.remove_edge(&edge_key);
    }

    for edge in patch.upsert_edges {
      self.validate_edge(&edge)?;
      self.upsert_edge(edge);
      edges_changed = true;
    }

    if edges_changed {
      self.rebuild_execution_order()?;
    }

    Ok(())
  }

  pub fn queue_note_event(&mut self, lane_id: &str, pitch: u8, velocity: u8, note_on: bool) {
    self.queue_note_event_at(lane_id, pitch, velocity, note_on, 0);
  }

  pub fn queue_note_event_at(
    &mut self,
    lane_id: &str,
    pitch: u8,
    velocity: u8,
    note_on: bool,
    sample_offset: i32,
  ) {
    let Some(lane) = self.instrument_lanes.get(lane_id) else {
      return;
    };

    let Some(runtime) = self.instrument_runtimes.get_mut(&lane.instrument_node_id) else {
      return;
    };

    match runtime {
      InstrumentRuntime::None => {}
      InstrumentRuntime::Sampler(_) | InstrumentRuntime::Vst3(_) => self
        .pending_note_events
        .entry(lane.instrument_node_id.clone())
        .or_default()
        .push(QueuedNoteEvent {
          pitch,
          velocity,
          note_on,
          sample_offset: sample_offset.max(0),
        }),
    }
  }

  pub fn queue_slot_audio_write(&mut self, write: RuntimeSlotAudioWrite) -> Result<(), String> {
    let slot = self
      .slots
      .get(&write.slot_id)
      .ok_or_else(|| format!("Unknown audio slot for write: {}", write.slot_id))?;

    if slot.signal_type != RuntimeSlotSignalType::AudioStream {
      return Err(format!("Slot {} is not an audio-stream slot.", write.slot_id));
    }

    if slot.direction != RuntimeSlotDirection::Output {
      return Err(format!("Slot {} is not an output slot.", write.slot_id));
    }

    self.pending_slot_audio_writes.push(PendingSlotAudioWrite {
      slot_id: write.slot_id,
      samples: write.samples,
      sample_offset: write.sample_offset.max(0),
    });
    Ok(())
  }

  pub fn apply_curve_value_write(&mut self, write: RuntimeCurveValueWrite) -> Result<(), String> {
    match write.parameter {
      RuntimeCurveParameter::MixerVolumeDb | RuntimeCurveParameter::MixerPan => {
        self
          .pending_curve_value_writes
          .entry(write.target_id.clone())
          .or_default()
          .push(write);
        Ok(())
      }
      RuntimeCurveParameter::Vst3Parameter(parameter_id) => {
        self.apply_vst3_parameter_write(
          &write.target_id,
          parameter_id,
          write.value as f64,
          write.sample_offset,
          write.ramp_duration_samples,
        )
      }
    }
  }

  fn apply_vst3_parameter_write(
    &mut self,
    target_id: &str,
    parameter_id: u32,
    normalized_value: f64,
    sample_offset: i32,
    ramp_duration_samples: i32,
  ) -> Result<(), String> {
    if let Some(runtime) = self.instrument_runtimes.get_mut(target_id) {
      return match runtime {
        InstrumentRuntime::Vst3(slot) => queue_vst3_parameter_curve(
          slot,
          parameter_id,
          normalized_value,
          sample_offset,
          ramp_duration_samples,
        ),
        InstrumentRuntime::Sampler(_) => Err(format!("Node {target_id} is a sampler runtime and does not expose VST3 parameters.")),
        InstrumentRuntime::None => Err(format!("Node {target_id} has no active runtime.")),
      };
    }

    if let Some(runtime) = self.effect_runtimes.get_mut(target_id) {
      return queue_vst3_parameter_curve(
        &mut runtime.slot,
        parameter_id,
        normalized_value,
        sample_offset,
        ramp_duration_samples,
      );
    }

    Err(format!("Node {target_id} is not a VST3 instrument/effect runtime target."))
  }

  pub fn render(&mut self, output: &mut [f32], frames: usize) {
    output.fill(0.0);
    if frames == 0 {
      return;
    }

    self.prepare_audio_buffers(frames);
    self.apply_pending_slot_audio_writes(frames);

    let execution_order = self.execution_order.clone();
    for node_id in execution_order {
      let Some(kind) = self.nodes.get(&node_id).map(|node| node.kind) else {
        continue;
      };

      match kind {
        RuntimeNodeKind::StrudelSource => {
          self.propagate_node_audio_outputs(&node_id, frames);
        }
        RuntimeNodeKind::InstrumentDevice => {
          self.render_instrument_node(&node_id, frames);
          self.propagate_node_audio_outputs(&node_id, frames);
        }
        RuntimeNodeKind::EffectDevice => {
          self.render_effect_node(&node_id, frames);
          self.propagate_node_audio_outputs(&node_id, frames);
        }
        RuntimeNodeKind::MixerDevice => {
          self.render_mixer_node(&node_id, frames);
          self.propagate_node_audio_outputs(&node_id, frames);
        }
        RuntimeNodeKind::AudioOutputDevice => {
          self.render_audio_output_node(&node_id, output, frames);
        }
        RuntimeNodeKind::MidiOutputDevice => {}
      }
    }
  }

  fn initialize_default_graph(&mut self) {
    self.add_node(RuntimeNode {
      id: STRUDEL_SOURCE_NODE_ID.to_string(),
      name: "Strudel Placeholder".to_string(),
      kind: RuntimeNodeKind::StrudelSource,
      inputs: Vec::new(),
      outputs: vec![STRUDEL_OUTPUT_SLOT_ID.to_string()],
    });
    self.add_audio_slot(
      STRUDEL_OUTPUT_SLOT_ID,
      STRUDEL_SOURCE_NODE_ID,
      RuntimeSlotDirection::Output,
    );

    self.add_node(RuntimeNode {
      id: MASTER_MIXER_NODE_ID.to_string(),
      name: "Master Mixer".to_string(),
      kind: RuntimeNodeKind::MixerDevice,
      inputs: vec![MASTER_MIXER_INPUT_SLOT_ID.to_string()],
      outputs: vec![MASTER_MIXER_OUTPUT_SLOT_ID.to_string()],
    });
    self.add_audio_slot(
      MASTER_MIXER_INPUT_SLOT_ID,
      MASTER_MIXER_NODE_ID,
      RuntimeSlotDirection::Input,
    );
    self.add_audio_slot(
      MASTER_MIXER_OUTPUT_SLOT_ID,
      MASTER_MIXER_NODE_ID,
      RuntimeSlotDirection::Output,
    );
    self.mixer_runtimes.insert(
      MASTER_MIXER_NODE_ID.to_string(),
      MixerRuntime {
        volume_db: 0.0,
        pan: 0.0,
        is_muted: false,
      },
    );

    self.add_node(RuntimeNode {
      id: AUDIO_OUTPUT_NODE_ID.to_string(),
      name: "Default Audio Output".to_string(),
      kind: RuntimeNodeKind::AudioOutputDevice,
      inputs: vec![AUDIO_OUTPUT_INPUT_SLOT_ID.to_string()],
      outputs: Vec::new(),
    });
    self.add_audio_slot(
      AUDIO_OUTPUT_INPUT_SLOT_ID,
      AUDIO_OUTPUT_NODE_ID,
      RuntimeSlotDirection::Input,
    );

    self.add_edge(RuntimeEdge {
      from_slot_id: STRUDEL_OUTPUT_SLOT_ID.to_string(),
      to_slot_id: MASTER_MIXER_INPUT_SLOT_ID.to_string(),
      signal_type: RuntimeSlotSignalType::AudioStream,
      gain_db: 0.0,
      is_enabled: true,
    });
    self.add_edge(RuntimeEdge {
      from_slot_id: MASTER_MIXER_OUTPUT_SLOT_ID.to_string(),
      to_slot_id: AUDIO_OUTPUT_INPUT_SLOT_ID.to_string(),
      signal_type: RuntimeSlotSignalType::AudioStream,
      gain_db: 0.0,
      is_enabled: true,
    });

    self.rebuild_execution_order().expect("default runtime graph must be acyclic");
  }

  fn ensure_instrument_lane(&mut self, lane_id: &str) -> InstrumentLane {
    if let Some(lane) = self.instrument_lanes.get(lane_id) {
      return lane.clone();
    }

    let node_id = format!("lane:{lane_id}:instrument-device");
    let note_input_slot_id = format!("lane:{lane_id}:note-in");
    let audio_output_slot_id = format!("lane:{lane_id}:audio-out");

    self.add_node(RuntimeNode {
      id: node_id.clone(),
      name: format!("Instrument Lane {lane_id}"),
      kind: RuntimeNodeKind::InstrumentDevice,
      inputs: vec![note_input_slot_id.clone()],
      outputs: vec![audio_output_slot_id.clone()],
    });
    self.add_slot(RuntimeSlot {
      id: note_input_slot_id.clone(),
      owner_node_id: node_id.clone(),
      direction: RuntimeSlotDirection::Input,
      signal_type: RuntimeSlotSignalType::NoteStream,
      channel_layout: None,
    });
    self.add_audio_slot(
      &audio_output_slot_id,
      &node_id,
      RuntimeSlotDirection::Output,
    );
    self.add_edge(RuntimeEdge {
      from_slot_id: audio_output_slot_id.clone(),
      to_slot_id: MASTER_MIXER_INPUT_SLOT_ID.to_string(),
      signal_type: RuntimeSlotSignalType::AudioStream,
      gain_db: 0.0,
      is_enabled: true,
    });

    let lane = InstrumentLane {
      id: lane_id.to_string(),
      order: self.next_instrument_order,
      instrument_node_id: node_id.clone(),
      note_input_slot_id,
      audio_output_slot_id,
    };

    self.next_instrument_order += 1;
    self.instrument_lanes.insert(lane_id.to_string(), lane.clone());
    self.instrument_runtimes.insert(node_id, InstrumentRuntime::None);
    self.rebuild_execution_order().expect("instrument lane insertion must preserve DAG");
    lane
  }

  fn rebuild_execution_order(&mut self) -> Result<(), String> {
    let mut indegree = self
      .nodes
      .keys()
      .cloned()
      .map(|node_id| (node_id, 0usize))
      .collect::<HashMap<_, _>>();
    let mut adjacency = self
      .nodes
      .keys()
      .cloned()
      .map(|node_id| (node_id, Vec::<String>::new()))
      .collect::<HashMap<_, _>>();

    for edge in &self.edges {
      let Some(from_slot) = self.slots.get(&edge.from_slot_id) else {
        return Err(format!("Edge source slot does not exist: {}", edge.from_slot_id));
      };
      let Some(to_slot) = self.slots.get(&edge.to_slot_id) else {
        return Err(format!("Edge target slot does not exist: {}", edge.to_slot_id));
      };

      if from_slot.owner_node_id == to_slot.owner_node_id {
        continue;
      }

      if let Some(neighbors) = adjacency.get_mut(&from_slot.owner_node_id) {
        neighbors.push(to_slot.owner_node_id.clone());
      }
      if let Some(value) = indegree.get_mut(&to_slot.owner_node_id) {
        *value += 1;
      }
    }

    let mut queue = indegree
      .iter()
      .filter_map(|(node_id, degree)| if *degree == 0 { Some(node_id.clone()) } else { None })
      .collect::<Vec<_>>();
    queue.sort();
    let mut queue = VecDeque::from(queue);
    let mut execution_order = Vec::with_capacity(self.nodes.len());

    while let Some(node_id) = queue.pop_front() {
      execution_order.push(node_id.clone());

      let mut neighbors = adjacency.remove(&node_id).unwrap_or_default();
      neighbors.sort();
      for neighbor in neighbors {
        let Some(value) = indegree.get_mut(&neighbor) else {
          continue;
        };
        *value = value.saturating_sub(1);
        if *value == 0 {
          queue.push_back(neighbor);
        }
      }
    }

    if execution_order.len() != self.nodes.len() {
      return Err("Runtime graph contains a cycle and cannot be executed.".to_string());
    }

    self.execution_order = execution_order;
    Ok(())
  }

  fn add_node(&mut self, node: RuntimeNode) {
    self.nodes.insert(node.id.clone(), node);
  }

  fn add_slot(&mut self, slot: RuntimeSlot) {
    self.slots.insert(slot.id.clone(), slot);
  }

  fn add_audio_slot(&mut self, slot_id: &str, owner_node_id: &str, direction: RuntimeSlotDirection) {
    self.add_slot(RuntimeSlot {
      id: slot_id.to_string(),
      owner_node_id: owner_node_id.to_string(),
      direction,
      signal_type: RuntimeSlotSignalType::AudioStream,
      channel_layout: Some(RuntimeChannelLayout::Stereo),
    });
    self.audio_slot_indices.insert(slot_id.to_string(), self.audio_buffers.len());
    self.audio_buffers.push(Vec::new());
  }

  fn add_edge(&mut self, edge: RuntimeEdge) {
    self.edges.push(edge);
  }

  fn update_mixer(&mut self, update: &RuntimeMixerUpdate) -> Result<(), String> {
    let node = self
      .nodes
      .get(&update.node_id)
      .ok_or_else(|| format!("Unknown mixer node: {}", update.node_id))?;

    if node.kind != RuntimeNodeKind::MixerDevice {
      return Err(format!("Node {} is not a mixer-device.", update.node_id));
    }

    let mixer = self
      .mixer_runtimes
      .get_mut(&update.node_id)
      .ok_or_else(|| format!("Mixer runtime not found for node {}", update.node_id))?;

    if let Some(volume_db) = update.volume_db {
      mixer.volume_db = volume_db;
    }
    if let Some(pan) = update.pan {
      mixer.pan = pan.clamp(-1.0, 1.0);
    }
    if let Some(is_muted) = update.is_muted {
      mixer.is_muted = is_muted;
    }

    Ok(())
  }

  fn validate_edge(&self, edge: &RuntimeEdge) -> Result<(), String> {
    let from_slot = self
      .slots
      .get(&edge.from_slot_id)
      .ok_or_else(|| format!("Edge source slot does not exist: {}", edge.from_slot_id))?;
    let to_slot = self
      .slots
      .get(&edge.to_slot_id)
      .ok_or_else(|| format!("Edge target slot does not exist: {}", edge.to_slot_id))?;

    if from_slot.signal_type != edge.signal_type {
      return Err(format!(
        "Edge source slot {} signal type does not match edge signal type.",
        edge.from_slot_id
      ));
    }
    if to_slot.signal_type != edge.signal_type {
      return Err(format!(
        "Edge target slot {} signal type does not match edge signal type.",
        edge.to_slot_id
      ));
    }
    if from_slot.direction != RuntimeSlotDirection::Output {
      return Err(format!("Edge source slot {} is not an output slot.", edge.from_slot_id));
    }
    if to_slot.direction != RuntimeSlotDirection::Input {
      return Err(format!("Edge target slot {} is not an input slot.", edge.to_slot_id));
    }

    Ok(())
  }

  fn upsert_edge(&mut self, edge: RuntimeEdge) {
    if let Some(existing) = self.edges.iter_mut().find(|existing| {
      existing.from_slot_id == edge.from_slot_id
        && existing.to_slot_id == edge.to_slot_id
        && existing.signal_type == edge.signal_type
    }) {
      *existing = edge;
      return;
    }

    self.edges.push(edge);
  }

  fn remove_edge(&mut self, edge_key: &RuntimeEdgeKey) -> bool {
    let before = self.edges.len();
    self.edges.retain(|edge| {
      !(edge.from_slot_id == edge_key.from_slot_id
        && edge.to_slot_id == edge_key.to_slot_id
        && edge.signal_type == edge_key.signal_type)
    });
    before != self.edges.len()
  }

  fn prepare_audio_buffers(&mut self, frames: usize) {
    let sample_count = frames * 2;
    for buffer in &mut self.audio_buffers {
      if buffer.len() != sample_count {
        buffer.resize(sample_count, 0.0);
      }
      buffer.fill(0.0);
    }
  }

  fn apply_pending_slot_audio_writes(&mut self, frames: usize) {
    let sample_count = frames * 2;
    let writes = std::mem::take(&mut self.pending_slot_audio_writes);

    for write in writes {
      let Some(buffer_index) = self.audio_slot_indices.get(&write.slot_id).copied() else {
        continue;
      };
      let Some(buffer) = self.audio_buffers.get_mut(buffer_index) else {
        continue;
      };

      let frame_offset = (write.sample_offset.max(0) as usize).min(frames);
      let sample_offset = frame_offset * 2;
      if sample_offset >= sample_count || sample_offset >= buffer.len() {
        continue;
      }

      let copy_count = (sample_count - sample_offset)
        .min(write.samples.len())
        .min(buffer.len() - sample_offset);
      buffer[sample_offset..sample_offset + copy_count]
        .copy_from_slice(&write.samples[..copy_count]);
    }
  }

  fn render_instrument_node(&mut self, node_id: &str, frames: usize) {
    let Some(output_slot_id) = self.first_audio_output_slot_id(node_id) else {
      return;
    };
    let Some(output_index) = self.audio_slot_indices.get(&output_slot_id).copied() else {
      return;
    };

    let (instrument_runtimes, audio_buffers, scratch_left, scratch_right) = (
      &mut self.instrument_runtimes,
      &mut self.audio_buffers,
      &mut self.scratch_left,
      &mut self.scratch_right,
    );

    let Some(runtime) = instrument_runtimes.get_mut(node_id) else {
      return;
    };

    let output_buffer = &mut audio_buffers[output_index];
    output_buffer.fill(0.0);
    let mut note_events = self.pending_note_events.remove(node_id).unwrap_or_default();
    note_events.sort_by_key(|event| event.sample_offset);

    match runtime {
      InstrumentRuntime::None => {}
      InstrumentRuntime::Sampler(slot) => {
        let mut rendered_frames = 0usize;
        for event in note_events {
          let event_offset = (event.sample_offset as usize).min(frames);
          if event_offset > rendered_frames {
            render_sampler_segment(
              slot,
              output_buffer,
              rendered_frames,
              event_offset - rendered_frames,
              scratch_left,
              scratch_right,
            );
            rendered_frames = event_offset;
          }
          apply_sampler_note_event(slot, event);
        }

        if rendered_frames < frames {
          render_sampler_segment(
            slot,
            output_buffer,
            rendered_frames,
            frames - rendered_frames,
            scratch_left,
            scratch_right,
          );
        }
      }
      InstrumentRuntime::Vst3(slot) => {
        for event in note_events {
          let _ = slot.queue_note_event_at(
            event.pitch,
            event.velocity,
            event.note_on,
            event.sample_offset.min(frames as i32),
          );
        }
        if let Err(error) = slot.render_into(output_buffer, frames) {
          eprintln!(
            "[audio-engine] Failed to render VST3 instrument node {} ({}): {}",
            node_id,
            slot.plugin_path(),
            error
          );
          output_buffer.fill(0.0);
        }
      }
    }
  }

  fn render_mixer_node(&mut self, node_id: &str, frames: usize) {
    let Some(input_slot_id) = self.first_audio_input_slot_id(node_id) else {
      return;
    };
    let Some(output_slot_id) = self.first_audio_output_slot_id(node_id) else {
      return;
    };
    let Some(input_index) = self.audio_slot_indices.get(&input_slot_id).copied() else {
      return;
    };
    let Some(output_index) = self.audio_slot_indices.get(&output_slot_id).copied() else {
      return;
    };

    if input_index == output_index {
      return;
    }

    let (input_buffer, output_buffer) = split_two_mut(&mut self.audio_buffers, input_index, output_index);
    output_buffer.fill(0.0);

    let Some(runtime) = self.mixer_runtimes.get_mut(node_id) else {
      return;
    };

    let mut state_changes = self
      .pending_curve_value_writes
      .remove(node_id)
      .unwrap_or_default()
      .into_iter()
      .filter_map(|write| match write.parameter {
        RuntimeCurveParameter::MixerVolumeDb => Some(PendingMixerStateChange {
          sample_offset: write.sample_offset,
          volume_db: Some(write.value),
          pan: None,
          ramp_duration_samples: write.ramp_duration_samples.max(0),
        }),
        RuntimeCurveParameter::MixerPan => Some(PendingMixerStateChange {
          sample_offset: write.sample_offset,
          volume_db: None,
          pan: Some(write.value),
          ramp_duration_samples: write.ramp_duration_samples.max(0),
        }),
        RuntimeCurveParameter::Vst3Parameter(_) => None,
      })
      .collect::<Vec<_>>();
    state_changes.sort_by_key(|change| change.sample_offset);

    let mut change_index = 0usize;
    let mut active_volume_ramp = None::<ActiveMixerRamp>;
    let mut active_pan_ramp = None::<ActiveMixerRamp>;

    for frame_index in 0..frames {
      while let Some(change) = state_changes.get(change_index).copied() {
        let event_offset = (change.sample_offset.max(0) as usize).min(frames);
        if event_offset != frame_index {
          break;
        }

        if let Some(volume_db) = change.volume_db {
          if change.ramp_duration_samples > 0 {
            active_volume_ramp = Some(ActiveMixerRamp {
              start_value: runtime.volume_db,
              target_value: volume_db,
              start_frame: frame_index,
              end_frame: frame_index + change.ramp_duration_samples as usize,
            });
          } else {
            runtime.volume_db = volume_db;
            active_volume_ramp = None;
          }
        }

        if let Some(pan) = change.pan {
          let target_pan = pan.clamp(-1.0, 1.0);
          if change.ramp_duration_samples > 0 {
            active_pan_ramp = Some(ActiveMixerRamp {
              start_value: runtime.pan,
              target_value: target_pan,
              start_frame: frame_index,
              end_frame: frame_index + change.ramp_duration_samples as usize,
            });
          } else {
            runtime.pan = target_pan;
            active_pan_ramp = None;
          }
        }

        change_index += 1;
      }

      if let Some(ramp) = active_volume_ramp {
        runtime.volume_db = interpolate_mixer_ramp(ramp, frame_index);
        if frame_index + 1 >= ramp.end_frame {
          runtime.volume_db = ramp.target_value;
          active_volume_ramp = None;
        }
      }

      if let Some(ramp) = active_pan_ramp {
        runtime.pan = interpolate_mixer_ramp(ramp, frame_index).clamp(-1.0, 1.0);
        if frame_index + 1 >= ramp.end_frame {
          runtime.pan = ramp.target_value.clamp(-1.0, 1.0);
          active_pan_ramp = None;
        }
      }

      render_mixer_segment(runtime, input_buffer, output_buffer, frame_index, frame_index + 1);
    }
  }

  fn render_effect_node(&mut self, node_id: &str, frames: usize) {
    let Some(input_slot_id) = self.first_audio_input_slot_id(node_id) else {
      return;
    };
    let Some(output_slot_id) = self.first_audio_output_slot_id(node_id) else {
      return;
    };
    let Some(input_index) = self.audio_slot_indices.get(&input_slot_id).copied() else {
      return;
    };
    let Some(output_index) = self.audio_slot_indices.get(&output_slot_id).copied() else {
      return;
    };

    let Some(runtime) = self.effect_runtimes.get_mut(node_id) else {
      return;
    };

    let (input_buffer, output_buffer) = split_two_mut(&mut self.audio_buffers, input_index, output_index);
    output_buffer.fill(0.0);

    if let Err(error) = runtime.slot.render_into_with_input(Some(input_buffer), output_buffer, frames) {
      eprintln!(
        "[audio-engine] Failed to render VST3 effect node {} ({}): {}",
        node_id,
        runtime.slot.plugin_path(),
        error
      );
      output_buffer.fill(0.0);
    }
  }

  fn render_audio_output_node(&mut self, node_id: &str, output: &mut [f32], frames: usize) {
    let Some(input_slot_id) = self.first_audio_input_slot_id(node_id) else {
      return;
    };
    let Some(input_index) = self.audio_slot_indices.get(&input_slot_id).copied() else {
      return;
    };
    let Some(input_buffer) = self.audio_buffers.get(input_index) else {
      return;
    };

    let sample_count = frames * 2;
    if output.len() < sample_count || input_buffer.len() < sample_count {
      return;
    }

    for sample_index in 0..sample_count {
      output[sample_index] += input_buffer[sample_index];
    }
  }

  fn propagate_node_audio_outputs(&mut self, node_id: &str, frames: usize) {
    let output_slots = self
      .nodes
      .get(node_id)
      .map(|node| node.outputs.clone())
      .unwrap_or_default();

    for slot_id in output_slots {
      self.propagate_audio_slot(&slot_id, frames);
    }
  }

  fn propagate_audio_slot(&mut self, slot_id: &str, frames: usize) {
    let Some(source_index) = self.audio_slot_indices.get(slot_id).copied() else {
      return;
    };

    let sample_count = frames * 2;
    let edges = self
      .edges
      .iter()
      .filter(|edge| {
        edge.is_enabled
          && edge.signal_type == RuntimeSlotSignalType::AudioStream
          && edge.from_slot_id == slot_id
      })
      .cloned()
      .collect::<Vec<_>>();

    for edge in edges {
      let Some(target_index) = self.audio_slot_indices.get(&edge.to_slot_id).copied() else {
        continue;
      };
      if source_index == target_index {
        continue;
      }

      let gain = db_to_gain(edge.gain_db);
      let (source_buffer, target_buffer) = split_two_mut(&mut self.audio_buffers, source_index, target_index);
      if source_buffer.len() < sample_count || target_buffer.len() < sample_count {
        continue;
      }

      for sample_index in 0..sample_count {
        target_buffer[sample_index] += source_buffer[sample_index] * gain;
      }
    }
  }

  fn first_audio_input_slot_id(&self, node_id: &str) -> Option<String> {
    self.first_slot_id(node_id, RuntimeSlotDirection::Input, RuntimeSlotSignalType::AudioStream)
  }

  fn first_audio_output_slot_id(&self, node_id: &str) -> Option<String> {
    self.first_slot_id(node_id, RuntimeSlotDirection::Output, RuntimeSlotSignalType::AudioStream)
  }

  fn first_slot_id(
    &self,
    node_id: &str,
    direction: RuntimeSlotDirection,
    signal_type: RuntimeSlotSignalType,
  ) -> Option<String> {
    let node = self.nodes.get(node_id)?;
    let candidates = if direction == RuntimeSlotDirection::Input {
      &node.inputs
    } else {
      &node.outputs
    };

    candidates.iter().find_map(|slot_id| {
      self
        .slots
        .get(slot_id)
        .filter(|slot| slot.direction == direction && slot.signal_type == signal_type)
        .map(|slot| slot.id.clone())
    })
  }

  fn load_sampler_runtime(
    &self,
    sound_font_path: &str,
    bank: u16,
    preset: u16,
    gain_db: f32,
  ) -> Result<SamplerRuntime, String> {
    let file = File::open(sound_font_path)
      .map_err(|error| format!("Failed to open SoundFont {sound_font_path}: {error}"))?;
    let mut reader = BufReader::new(file);
    let sound_font = Arc::new(
      SoundFont::new(&mut reader)
        .map_err(|error| format!("Failed to parse SoundFont {sound_font_path}: {error}"))?,
    );
    let settings = SynthesizerSettings::new(self.sample_rate);
    let mut synth = Synthesizer::new(&sound_font, &settings)
      .map_err(|error| format!("Failed to create SoundFont synthesizer: {error}"))?;
    synth.process_midi_message(0, 0xB0, 0x00, bank as i32);
    synth.process_midi_message(0, 0xC0, preset as i32, 0);

    Ok(SamplerRuntime {
      sound_font,
      synth,
      gain: db_to_gain(gain_db),
    })
  }
}

fn split_two_mut<T>(items: &mut [T], first_index: usize, second_index: usize) -> (&mut T, &mut T) {
  assert_ne!(first_index, second_index);
  if first_index < second_index {
    let (left, right) = items.split_at_mut(second_index);
    (&mut left[first_index], &mut right[0])
  } else {
    let (left, right) = items.split_at_mut(first_index);
    (&mut right[0], &mut left[second_index])
  }
}

fn apply_sampler_note_event(slot: &mut SamplerRuntime, event: QueuedNoteEvent) {
  if event.note_on {
    slot
      .synth
      .note_on(0, event.pitch as i32, (event.velocity as i32).clamp(0, 127));
  } else {
    slot.synth.note_off(0, event.pitch as i32);
  }
}

fn render_sampler_segment(
  slot: &mut SamplerRuntime,
  output_buffer: &mut [f32],
  frame_offset: usize,
  frames: usize,
  scratch_left: &mut Vec<f32>,
  scratch_right: &mut Vec<f32>,
) {
  if frames == 0 {
    return;
  }

  scratch_left.resize(frames, 0.0);
  scratch_right.resize(frames, 0.0);
  scratch_left.fill(0.0);
  scratch_right.fill(0.0);
  slot.synth.render(&mut scratch_left[..frames], &mut scratch_right[..frames]);

  for frame_index in 0..frames {
    let output_index = (frame_offset + frame_index) * 2;
    output_buffer[output_index] += scratch_left[frame_index] * slot.gain;
    output_buffer[output_index + 1] += scratch_right[frame_index] * slot.gain;
  }
}

fn render_mixer_segment(
  runtime: &MixerRuntime,
  input_buffer: &[f32],
  output_buffer: &mut [f32],
  start_frame: usize,
  end_frame: usize,
) {
  if runtime.is_muted || end_frame <= start_frame {
    return;
  }

  let gain = db_to_gain(runtime.volume_db);
  let pan = runtime.pan.clamp(-1.0, 1.0);
  let angle = (pan + 1.0) * FRAC_PI_4;
  let left_pan_gain = angle.cos();
  let right_pan_gain = angle.sin();

  for frame_index in start_frame..end_frame {
    let sample_index = frame_index * 2;
    output_buffer[sample_index] = input_buffer[sample_index] * gain * left_pan_gain;
    output_buffer[sample_index + 1] = input_buffer[sample_index + 1] * gain * right_pan_gain;
  }
}

fn queue_vst3_parameter_curve(
  slot: &mut PreparedVst3Slot,
  parameter_id: u32,
  normalized_value: f64,
  sample_offset: i32,
  ramp_duration_samples: i32,
) -> Result<(), String> {
  let sample_offset = sample_offset.max(0);
  let normalized_value = normalized_value.clamp(0.0, 1.0);
  if ramp_duration_samples <= 0 {
    return slot.queue_parameter_change(parameter_id, normalized_value, sample_offset);
  }

  let ramp_duration_samples = ramp_duration_samples.max(1);
  let start_value = slot
    .current_parameter_value(parameter_id)
    .unwrap_or(normalized_value);

  let point_count = ramp_duration_samples.clamp(2, 32) as usize;
  for point_index in 0..=point_count {
    let progress = point_index as f64 / point_count as f64;
    let point_offset =
      sample_offset + ((ramp_duration_samples as f64 * progress).round() as i32).max(0);
    let point_value = start_value + (normalized_value - start_value) * progress;
    slot.queue_parameter_change(parameter_id, point_value, point_offset)?;
  }

  Ok(())
}

fn interpolate_mixer_ramp(ramp: ActiveMixerRamp, frame_index: usize) -> f32 {
  if ramp.end_frame <= ramp.start_frame {
    return ramp.target_value;
  }

  let elapsed_frames = frame_index.saturating_sub(ramp.start_frame) + 1;
  let total_frames = ramp.end_frame.saturating_sub(ramp.start_frame).max(1);
  let progress = (elapsed_frames as f32 / total_frames as f32).clamp(0.0, 1.0);
  ramp.start_value + (ramp.target_value - ramp.start_value) * progress
}

fn db_to_gain(value: f32) -> f32 {
  10.0_f32.powf(value / 20.0)
}
