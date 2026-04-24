#![allow(dead_code)]

use hound::{SampleFormat, WavSpec, WavWriter};
use libloading::Library;
use std::cell::RefCell;
use std::cmp;
use std::collections::HashMap;
use std::ffi::{c_char, c_void};
use std::fs;
use std::path::{Path, PathBuf};
use std::ptr;
use vst3::com_scrape_types::SmartPtr;
use vst3::{Class, ComPtr, ComWrapper, Steinberg::Vst::*, Steinberg::*};

#[derive(Clone)]
pub struct PluginInspectionSummary {
  pub plugin_format: String,
  pub architecture: String,
  pub entry_point: Option<String>,
  pub valid: bool,
  pub error: Option<String>,
}

pub struct Vst3ClassInfo {
  pub cid: String,
  pub category: String,
  pub name: String,
}

pub struct Vst3BusInfo {
  pub media_type: String,
  pub direction: String,
  pub index: i32,
  pub channels: i32,
  pub name: String,
  pub active_by_default: bool,
}

pub struct Vst3ParameterInfo {
  pub id: u32,
  pub title: String,
  pub units: String,
  pub step_count: i32,
  pub default_normalized_value: f64,
  pub flags: i32,
}

pub struct Vst3ProgramInfo {
  pub list_id: i32,
  pub name: String,
  pub program_count: i32,
}

pub struct Vst3ProbeReport {
  pub bundle_path: String,
  pub binary_path: String,
  pub classes: Vec<Vst3ClassInfo>,
  pub selected_class: Option<Vst3ClassInfo>,
  pub buses: Vec<Vst3BusInfo>,
  pub parameters: Vec<Vst3ParameterInfo>,
  pub programs: Vec<Vst3ProgramInfo>,
}

pub struct RenderTestOptions {
  pub plugin_path: String,
  pub output_path: String,
  pub sample_rate: f64,
  pub block_size: usize,
  pub duration_seconds: f64,
  pub note_pitch: i16,
  pub note_velocity: f32,
}

pub struct RenderTestReport {
  pub output_path: String,
  pub duration_seconds: f64,
  pub sample_rate: f64,
  pub peak_level: f32,
}

pub const DEFAULT_MAX_BLOCK_SIZE: usize = 2048;

pub struct PreparedVst3Slot {
  plugin_path: String,
  plugin_storage: Option<String>,
  component: ComPtr<IComponent>,
  processor: ComPtr<IAudioProcessor>,
  controller: Option<ComPtr<IEditController>>,
  input_buses: Vec<OwnedAudioBusBuffers>,
  input_bus_buffers: Vec<AudioBusBuffers>,
  output_buses: Vec<OwnedAudioBusBuffers>,
  output_bus_buffers: Vec<AudioBusBuffers>,
  event_bus_count: usize,
  process_context: ProcessContext,
  pending_events: Vec<Event>,
  pending_parameter_changes: Vec<PendingParameterChange>,
  max_block_size: usize,
  sample_cursor: i64,
  loaded_plugin: LoadedPlugin,
}

#[derive(Clone, Copy)]
struct PendingParameterChange {
  parameter_id: u32,
  normalized_value: f64,
  sample_offset: i32,
}

unsafe impl Send for PreparedVst3Slot {}

impl PreparedVst3Slot {
  pub fn plugin_path(&self) -> &str {
    &self.plugin_path
  }

  #[allow(dead_code)]
  pub fn plugin_storage(&self) -> Option<&str> {
    self.plugin_storage.as_deref()
  }

  pub fn queue_note_event(&mut self, pitch: u8, velocity: u8, note_on: bool) {
    self.queue_note_event_at(pitch, velocity, note_on, 0);
  }

  pub fn queue_note_event_at(&mut self, pitch: u8, velocity: u8, note_on: bool, sample_offset: i32) {
    let event = if note_on {
      make_note_on_event(
        pitch as i16,
        (velocity as f32 / 127.0).clamp(0.0, 1.0),
        sample_offset.max(0),
      )
    } else {
      make_note_off_event(pitch as i16, sample_offset.max(0))
    };
    self.pending_events.push(event);
  }

  pub fn queue_parameter_change(
    &mut self,
    parameter_id: u32,
    normalized_value: f64,
    sample_offset: i32,
  ) -> Result<(), String> {
    let normalized_value = normalized_value.clamp(0.0, 1.0);

    if let Some(controller) = self.controller.as_ref() {
      unsafe {
        let _ = controller.setParamNormalized(parameter_id, normalized_value);
      }
    }

    self.pending_parameter_changes.push(PendingParameterChange {
      parameter_id,
      normalized_value,
      sample_offset: sample_offset.max(0),
    });
    Ok(())
  }

  pub fn current_parameter_value(&self, parameter_id: u32) -> Option<f64> {
    let controller = self.controller.as_ref()?;
    unsafe { Some(controller.getParamNormalized(parameter_id).clamp(0.0, 1.0)) }
  }

  pub fn render_into(&mut self, output: &mut [f32], frames: usize) -> Result<(), String> {
    self.render_into_with_input(None, output, frames)
  }

  pub fn render_into_with_input(
    &mut self,
    input: Option<&[f32]>,
    output: &mut [f32],
    frames: usize,
  ) -> Result<(), String> {
    if frames > self.max_block_size {
      return Err(format!(
        "Requested VST3 render block {frames} exceeds configured max block size {}.",
        self.max_block_size
      ));
    }

    if output.len() < frames * 2 {
      return Err("Output buffer is smaller than the requested stereo frame count.".to_string());
    }

    if let Some(input) = input {
      if input.len() < frames * 2 {
        return Err("Input buffer is smaller than the requested stereo frame count.".to_string());
      }
    }

    for bus in &mut self.input_buses {
      bus.prepare_for_process(frames, true);
    }

    if let Some(input) = input {
      if let Some(main_input) = self.input_buses.first_mut() {
        main_input.write_interleaved_stereo(input, frames);
      }
    }

    for bus in &mut self.output_buses {
      bus.prepare_for_process(frames, false);
    }

    for (index, bus) in self.input_buses.iter_mut().enumerate() {
      self.input_bus_buffers[index] = bus.as_vst3();
    }
    for (index, bus) in self.output_buses.iter_mut().enumerate() {
      self.output_bus_buffers[index] = bus.as_vst3();
    }

    let queued_events = std::mem::take(&mut self.pending_events);
    let event_list_wrapper = ComWrapper::new(SimpleEventList::new(queued_events));
    let event_list = event_list_wrapper
      .to_com_ptr::<IEventList>()
      .ok_or_else(|| "Failed to create VST3 event list.".to_string())?;

    let queued_parameter_changes = std::mem::take(&mut self.pending_parameter_changes);
    let parameter_changes_wrapper = ComWrapper::new(SimpleParameterChanges::new(queued_parameter_changes));
    let parameter_changes = parameter_changes_wrapper
      .to_com_ptr::<IParameterChanges>()
      .ok_or_else(|| "Failed to create VST3 parameter change list.".to_string())?;

    self.process_context.projectTimeSamples = self.sample_cursor;
    self.process_context.continousTimeSamples = self.sample_cursor;

    let mut process_data = ProcessData {
      processMode: ProcessModes_::kRealtime as i32,
      symbolicSampleSize: SymbolicSampleSizes_::kSample32 as i32,
      numSamples: frames as i32,
      numInputs: self.input_bus_buffers.len() as i32,
      numOutputs: self.output_bus_buffers.len() as i32,
      inputs: if self.input_bus_buffers.is_empty() {
        ptr::null_mut()
      } else {
        self.input_bus_buffers.as_mut_ptr()
      },
      outputs: if self.output_bus_buffers.is_empty() {
        ptr::null_mut()
      } else {
        self.output_bus_buffers.as_mut_ptr()
      },
      inputParameterChanges: if unsafe { parameter_changes.getParameterCount() } == 0 {
        ptr::null_mut()
      } else {
        parameter_changes.ptr() as *mut IParameterChanges
      },
      outputParameterChanges: ptr::null_mut(),
      inputEvents: if self.event_bus_count == 0 {
        ptr::null_mut()
      } else {
        event_list.ptr() as *mut IEventList
      },
      outputEvents: ptr::null_mut(),
      processContext: &mut self.process_context,
    };

    unsafe {
      check_result(self.processor.process(&mut process_data), "process")?;
    }

    if let Some(main_out) = self.output_buses.first() {
      for frame_index in 0..frames {
        let left = main_out.sample(0, frame_index);
        let right = if main_out.channel_count() > 1 {
          main_out.sample(1, frame_index)
        } else {
          left
        };
        let output_index = frame_index * 2;
        output[output_index] += left;
        output[output_index + 1] += right;
      }
    }

    self.sample_cursor += frames as i64;

    Ok(())
  }
}

impl Drop for PreparedVst3Slot {
  fn drop(&mut self) {
    unsafe {
      let _ = self.processor.setProcessing(0);
      let _ = self.component.setActive(0);
      if let Some(controller) = self.controller.as_ref() {
        let _ = controller.terminate();
      }
      let _ = self.component.terminate();
    }
  }
}

pub fn prepare_runtime_slot(
  plugin_path: &str,
  plugin_storage: Option<String>,
  sample_rate: f64,
  max_block_size: usize,
) -> Result<PreparedVst3Slot, String> {
  let inspection = inspect_plugin(plugin_path);
  if !inspection.valid {
    return Err(inspection.error.unwrap_or_else(|| "Plugin inspection failed.".to_string()));
  }

  let binary_path = resolve_vst3_binary_path(plugin_path)?;
  let loaded_plugin = load_plugin(&binary_path)?;
  let classes = enumerate_classes(&loaded_plugin.factory)?;
  let selected_index = find_component_class_index(&loaded_plugin.factory, &classes)?;

  let host_wrapper = ComWrapper::new(HostApplication);
  let host = host_wrapper
    .to_com_ptr::<IHostApplication>()
    .ok_or_else(|| "Failed to create host application COM object.".to_string())?;
  let component = create_component(&loaded_plugin.factory, &classes[selected_index])?;
  unsafe {
    check_result(component.initialize(host.ptr() as *mut FUnknown), "Component initialize")?;
  }

  let processor = component
    .cast::<IAudioProcessor>()
    .ok_or_else(|| "Selected VST3 class does not expose IAudioProcessor.".to_string())?;
  let controller = create_controller(&loaded_plugin.factory, &component, host.ptr() as *mut FUnknown)?;

  let bus_layout = prepare_bus_layout(&component);
  activate_buses(&component, &bus_layout);
  configure_speaker_arrangements(&processor, &bus_layout)?;

  let mut setup = ProcessSetup {
    processMode: ProcessModes_::kRealtime as i32,
    symbolicSampleSize: SymbolicSampleSizes_::kSample32 as i32,
    maxSamplesPerBlock: max_block_size as i32,
    sampleRate: sample_rate,
  };

  unsafe {
    check_result(processor.setupProcessing(&mut setup), "setupProcessing")?;
    check_result(component.setActive(1), "setActive(true)")?;
    check_result(processor.setProcessing(1), "setProcessing(true)")?;
  }

  let mut input_buses = bus_layout
    .audio_inputs
    .iter()
    .map(|bus| OwnedAudioBusBuffers::new(bus.channelCount as usize, max_block_size, true))
    .collect::<Vec<_>>();
  let input_bus_buffers = input_buses.iter_mut().map(OwnedAudioBusBuffers::as_vst3).collect::<Vec<_>>();
  let mut output_buses = bus_layout
    .audio_outputs
    .iter()
    .map(|bus| OwnedAudioBusBuffers::new(bus.channelCount as usize, max_block_size, false))
    .collect::<Vec<_>>();
  let output_bus_buffers = output_buses.iter_mut().map(OwnedAudioBusBuffers::as_vst3).collect::<Vec<_>>();

  Ok(PreparedVst3Slot {
    plugin_path: plugin_path.to_string(),
    plugin_storage,
    component,
    processor,
    controller,
    input_buses,
    input_bus_buffers,
    output_buses,
    output_bus_buffers,
    event_bus_count: bus_layout.event_inputs.len(),
    process_context: ProcessContext {
      state: (ProcessContext_::StatesAndFlags_::kPlaying | ProcessContext_::StatesAndFlags_::kTempoValid) as u32,
      sampleRate: sample_rate,
      projectTimeSamples: 0,
      systemTime: 0,
      continousTimeSamples: 0,
      projectTimeMusic: 0.0,
      barPositionMusic: 0.0,
      cycleStartMusic: 0.0,
      cycleEndMusic: 0.0,
      tempo: 120.0,
      timeSigNumerator: 4,
      timeSigDenominator: 4,
      chord: Chord {
        keyNote: 0,
        rootNote: 0,
        chordMask: 0,
      },
      smpteOffsetSubframes: 0,
      frameRate: FrameRate {
        framesPerSecond: 0,
        flags: 0,
      },
      samplesToNextClock: 0,
    },
    pending_events: Vec::new(),
    pending_parameter_changes: Vec::new(),
    max_block_size,
    sample_cursor: 0,
    loaded_plugin,
  })
}

pub fn inspect_plugin(plugin_path: &str) -> PluginInspectionSummary {
  let extension_format = infer_plugin_format(plugin_path);

  if extension_format == "unknown" {
    return PluginInspectionSummary {
      plugin_format: extension_format,
      architecture: "unknown".to_string(),
      entry_point: None,
      valid: false,
      error: Some("Unsupported plugin file extension. Import an x64 .vst3 plugin.".to_string()),
    };
  }

  let resolved_binary = match resolve_vst3_binary_path(plugin_path) {
    Ok(path) => path,
    Err(error) => {
      return PluginInspectionSummary {
        plugin_format: extension_format,
        architecture: "unknown".to_string(),
        entry_point: None,
        valid: false,
        error: Some(error),
      }
    }
  };

  let architecture = inspect_plugin_architecture(&resolved_binary)
    .unwrap_or_else(|error| format!("unknown ({error})"));

  if architecture != "x64" {
    return PluginInspectionSummary {
      plugin_format: extension_format,
      architecture,
      entry_point: None,
      valid: false,
      error: Some("Only x64 VST3 plugins are supported by the current host.".to_string()),
    };
  }

  unsafe {
    let library = match Library::new(&resolved_binary) {
      Ok(library) => library,
      Err(error) => {
        return PluginInspectionSummary {
          plugin_format: extension_format,
          architecture,
          entry_point: None,
          valid: false,
          error: Some(format!("Failed to load plugin library: {error}")),
        }
      }
    };

    if library.get::<*mut c_void>(b"GetPluginFactory\0").is_ok() {
      return PluginInspectionSummary {
        plugin_format: "vst3".to_string(),
        architecture,
        entry_point: Some("GetPluginFactory".to_string()),
        valid: true,
        error: None,
      };
    }

    if extension_format == "vst2" {
      return PluginInspectionSummary {
        plugin_format: extension_format,
        architecture,
        entry_point: None,
        valid: false,
        error: Some("VST2 is disabled. Import an x64 VST3 plugin instead.".to_string()),
      };
    }
  }

  PluginInspectionSummary {
    plugin_format: extension_format,
    architecture,
    entry_point: None,
    valid: false,
    error: Some("No VST3 GetPluginFactory export was found in the library.".to_string()),
  }
}

pub fn probe_plugin(plugin_path: &str) -> Result<Vst3ProbeReport, String> {
  eprintln!("[vst3-probe] stage=inspect-plugin path={plugin_path}");
  let inspection = inspect_plugin(plugin_path);
  if !inspection.valid {
    return Err(inspection.error.unwrap_or_else(|| "Plugin inspection failed.".to_string()));
  }

  let bundle_path = PathBuf::from(plugin_path);
  eprintln!("[vst3-probe] stage=resolve-binary");
  let binary_path = resolve_vst3_binary_path(plugin_path)?;
  eprintln!("[vst3-probe] stage=load-plugin binary={}", binary_path.display());
  let loaded = load_plugin(&binary_path)?;
  eprintln!("[vst3-probe] stage=enumerate-classes");
  let classes = enumerate_classes(&loaded.factory)?;
  eprintln!("[vst3-probe] stage=find-component-class class-count={}", classes.len());
  let selected_index = find_component_class_index(&loaded.factory, &classes)?;
  let selected_class = classes.get(selected_index).map(|info| Vst3ClassInfo {
    cid: cid_to_string(&info.cid),
    category: read_char8_string(&info.category),
    name: read_char8_string(&info.name),
  });

  eprintln!("[vst3-probe] stage=create-host-context");
  let host_wrapper = ComWrapper::new(HostApplication);
  let host = host_wrapper
    .to_com_ptr::<IHostApplication>()
    .ok_or_else(|| "Failed to create host application COM object.".to_string())?;

  eprintln!("[vst3-probe] stage=create-component selected-index={selected_index}");
  let component = create_component(&loaded.factory, &classes[selected_index])?;
  eprintln!("[vst3-probe] stage=component-initialize");
  unsafe {
    check_result(component.initialize(host.ptr() as *mut FUnknown), "Component initialize")?;
  }

  eprintln!("[vst3-probe] stage=enumerate-buses");
  let buses = enumerate_buses(&component);
  eprintln!("[vst3-probe] stage=create-controller");
  let controller = create_controller(&loaded.factory, &component, host.ptr() as *mut FUnknown)?;
  eprintln!("[vst3-probe] stage=enumerate-parameters");
  let parameters = enumerate_parameters(controller.as_ref());
  eprintln!("[vst3-probe] stage=enumerate-programs");
  let programs = enumerate_programs(controller.as_ref());

  eprintln!("[vst3-probe] stage=terminate");
  unsafe {
    let _ = component.terminate();
    if let Some(controller) = controller.as_ref() {
      let _ = controller.terminate();
    }
  }

  Ok(Vst3ProbeReport {
    bundle_path: bundle_path.display().to_string(),
    binary_path: binary_path.display().to_string(),
    classes: classes
      .iter()
      .map(|info| Vst3ClassInfo {
        cid: cid_to_string(&info.cid),
        category: read_char8_string(&info.category),
        name: read_char8_string(&info.name),
      })
      .collect(),
    selected_class,
    buses,
    parameters,
    programs,
  })
}

pub fn render_test_note_to_wav(options: RenderTestOptions) -> Result<RenderTestReport, String> {
  if options.sample_rate <= 0.0 {
    return Err("Sample rate must be greater than zero.".to_string());
  }

  if options.block_size == 0 {
    return Err("Block size must be greater than zero.".to_string());
  }

  let total_frames = (options.duration_seconds.max(0.1) * options.sample_rate).round() as usize;
  let note_off_frame = total_frames.saturating_sub(options.block_size);
  let mut slot = prepare_runtime_slot(
    &options.plugin_path,
    None,
    options.sample_rate,
    options.block_size.max(DEFAULT_MAX_BLOCK_SIZE.min(options.block_size)),
  )?;

  let mut rendered = vec![0.0_f32; total_frames * 2];
  let mut frame_cursor = 0usize;
  let mut peak_level = 0.0_f32;

  while frame_cursor < total_frames {
    let frames_this_block = (total_frames - frame_cursor).min(options.block_size);
    if frame_cursor == 0 {
      slot.queue_note_event(options.note_pitch as u8, (options.note_velocity * 127.0) as u8, true);
    }

    if frame_cursor <= note_off_frame && frame_cursor + frames_this_block > note_off_frame {
      slot.queue_note_event(options.note_pitch as u8, 0, false);
    }

    let block_slice = &mut rendered[frame_cursor * 2..(frame_cursor + frames_this_block) * 2];
    slot.render_into(block_slice, frames_this_block)?;

    for frame in block_slice.chunks_exact(2) {
      peak_level = peak_level.max(frame[0].abs()).max(frame[1].abs());
    }

    frame_cursor += frames_this_block;
  }

  write_wav_file(&options.output_path, options.sample_rate, &rendered)?;

  Ok(RenderTestReport {
    output_path: options.output_path,
    duration_seconds: options.duration_seconds,
    sample_rate: options.sample_rate,
    peak_level,
  })
}

pub fn resolve_vst3_binary_path(plugin_path: &str) -> Result<PathBuf, String> {
  let path = PathBuf::from(plugin_path);

  if path.is_file() {
    return Ok(path);
  }

  if !path.is_dir() {
    return Err(format!("Plugin path does not exist: {plugin_path}"));
  }

  let plugin_name = path
    .file_stem()
    .and_then(|value| value.to_str())
    .ok_or_else(|| "Failed to resolve VST3 bundle name.".to_string())?;

  let candidate = path
    .join("Contents")
    .join("x86_64-win")
    .join(format!("{plugin_name}.vst3"));

  if candidate.is_file() {
    return Ok(candidate);
  }

  let fallback_root = path.join("Contents").join("x86_64-win");
  if fallback_root.is_dir() {
    if let Some(candidate) = fs::read_dir(&fallback_root)
      .map_err(|error| format!("Failed to inspect VST3 bundle: {error}"))?
      .filter_map(|entry| entry.ok())
      .map(|entry| entry.path())
      .find(|entry| entry.is_file() && entry.extension().and_then(|value| value.to_str()).map(|value| value.eq_ignore_ascii_case("vst3")).unwrap_or(false))
    {
      return Ok(candidate);
    }
  }

  Err("Failed to locate x64 VST3 binary inside the bundle. Expected Contents/x86_64-win/<PluginName>.vst3.".to_string())
}

fn infer_plugin_format(plugin_path: &str) -> String {
  match Path::new(plugin_path)
    .extension()
    .and_then(|extension| extension.to_str())
    .map(|extension| extension.to_ascii_lowercase())
    .as_deref()
  {
    Some("vst3") => "vst3".to_string(),
    Some("dll") => "vst2".to_string(),
    _ => "unknown".to_string(),
  }
}

fn inspect_plugin_architecture(plugin_path: &Path) -> Result<String, String> {
  let bytes = fs::read(plugin_path)
    .map_err(|error| format!("failed to read plugin file: {error}"))?;

  if bytes.len() < 0x40 {
    return Err("file is too small to be a PE image".to_string());
  }

  let pe_offset = u32::from_le_bytes(bytes[0x3c..0x40].try_into().unwrap()) as usize;
  if bytes.len() < pe_offset + 6 {
    return Err("file is missing a complete PE header".to_string());
  }

  if &bytes[pe_offset..pe_offset + 4] != b"PE\0\0" {
    return Err("file does not contain a valid PE signature".to_string());
  }

  let machine = u16::from_le_bytes(bytes[pe_offset + 4..pe_offset + 6].try_into().unwrap());
  Ok(match machine {
    0x014c => "x86".to_string(),
    0x8664 => "x64".to_string(),
    0x0200 => "ia64".to_string(),
    _ => format!("0x{machine:04x}"),
  })
}

type GetPluginFactoryProc = unsafe extern "system" fn() -> *mut IPluginFactory;

struct LoadedPlugin {
  factory: ComPtr<IPluginFactory>,
  _library: Library,
}

struct BusLayout {
  audio_inputs: Vec<BusInfo>,
  audio_outputs: Vec<BusInfo>,
  event_inputs: Vec<BusInfo>,
}

fn load_plugin(binary_path: &Path) -> Result<LoadedPlugin, String> {
  unsafe {
    let library = Library::new(binary_path)
      .map_err(|error| format!("Failed to load plugin library: {error}"))?;
    let factory_symbol = library
      .get::<GetPluginFactoryProc>(b"GetPluginFactory\0")
      .map_err(|error| format!("Failed to load GetPluginFactory export: {error}"))?;
    let factory = factory_symbol();
    let factory = ComPtr::from_raw(factory)
      .ok_or_else(|| "GetPluginFactory returned a null pointer.".to_string())?;

    Ok(LoadedPlugin {
      factory,
      _library: library,
    })
  }
}

fn enumerate_classes(factory: &ComPtr<IPluginFactory>) -> Result<Vec<PClassInfo>, String> {
  let count = unsafe { factory.countClasses() };
  let mut classes = Vec::with_capacity(count as usize);

  for index in 0..count {
    let mut info = PClassInfo {
      cid: [0; 16],
      cardinality: 0,
      category: [0; 32],
      name: [0; 64],
    };
    unsafe {
      check_result(factory.getClassInfo(index, &mut info), "getClassInfo")?;
    }
    classes.push(info);
  }

  Ok(classes)
}

fn find_component_class_index(factory: &ComPtr<IPluginFactory>, classes: &[PClassInfo]) -> Result<usize, String> {
  for (index, info) in classes.iter().enumerate() {
    if create_component(factory, info).is_ok() {
      return Ok(index);
    }
  }

  Err("No VST3 component class was found in the module.".to_string())
}

fn create_component(factory: &ComPtr<IPluginFactory>, class_info: &PClassInfo) -> Result<ComPtr<IComponent>, String> {
  unsafe {
    let class_id = class_info.cid;
    let interface_id = IComponent_iid;
    let mut object = ptr::null_mut();
    check_result(
      factory.createInstance(class_id.as_ptr(), interface_id.as_ptr(), &mut object),
      "createInstance(IComponent)",
    )?;
    ComPtr::from_raw(object as *mut IComponent)
      .ok_or_else(|| "Factory returned a null IComponent pointer.".to_string())
  }
}

fn create_controller(
  factory: &ComPtr<IPluginFactory>,
  component: &ComPtr<IComponent>,
  host_context: *mut FUnknown,
) -> Result<Option<ComPtr<IEditController>>, String> {
  let mut controller_id = [0; 16];
  unsafe {
    if component.getControllerClassId(&mut controller_id) != kResultOk {
      return Ok(None);
    }
  }

  if controller_id.iter().all(|value| *value == 0) {
    return Ok(None);
  }

  unsafe {
    let interface_id = IEditController_iid;
    let mut controller_object = ptr::null_mut();
    check_result(
      factory.createInstance(controller_id.as_ptr(), interface_id.as_ptr(), &mut controller_object),
      "createInstance(IEditController)",
    )?;

    let controller = ComPtr::from_raw(controller_object as *mut IEditController)
      .ok_or_else(|| "Factory returned a null IEditController pointer.".to_string())?;
    check_result(controller.initialize(host_context), "Controller initialize")?;
    sync_controller_with_component(component, &controller)?;
    let controller = prefer_controller_with_parameters(component, controller);
    attach_component_handler(&controller)?;
    Ok(Some(controller))
  }
}

fn sync_controller_with_component(
  component: &ComPtr<IComponent>,
  controller: &ComPtr<IEditController>,
) -> Result<(), String> {
  if let (Some(component_connection), Some(controller_connection)) = (
    component.cast::<IConnectionPoint>(),
    controller.cast::<IConnectionPoint>(),
  ) {
    unsafe {
      let _ = component_connection.connect(controller_connection.ptr() as *mut IConnectionPoint);
      let _ = controller_connection.connect(component_connection.ptr() as *mut IConnectionPoint);
    }
  }

  let stream_wrapper = ComWrapper::new(MemoryStream::default());
  let stream = stream_wrapper
    .to_com_ptr::<IBStream>()
    .ok_or_else(|| "Failed to create component state stream.".to_string())?;

  unsafe {
    let get_state_result = component.getState(stream.ptr() as *mut IBStream);
    if get_state_result == kResultOk || get_state_result == kResultTrue {
      let _ = stream.seek(0, IBStream_::IStreamSeekMode_::kIBSeekSet, ptr::null_mut());
      let set_state_result = controller.setComponentState(stream.ptr() as *mut IBStream);
      if set_state_result != kResultOk && set_state_result != kResultTrue && set_state_result != kNotImplemented {
        return Err(format!(
          "Controller setComponentState failed with VST3 result 0x{:08x}.",
          set_state_result as u32
        ));
      }
    }
  }

  Ok(())
}

fn prefer_controller_with_parameters(
  component: &ComPtr<IComponent>,
  controller: ComPtr<IEditController>,
) -> ComPtr<IEditController> {
  if unsafe { controller.getParameterCount() } > 0 {
    return controller;
  }

  let Some(component_controller) = component.cast::<IEditController>() else {
    return controller;
  };

  if unsafe { component_controller.getParameterCount() } > 0 {
    component_controller
  } else {
    controller
  }
}

fn attach_component_handler(controller: &ComPtr<IEditController>) -> Result<(), String> {
  let handler_wrapper = ComWrapper::new(ComponentHandler);
  let handler = handler_wrapper
    .to_com_ptr::<IComponentHandler>()
    .ok_or_else(|| "Failed to create component handler COM object.".to_string())?;
  unsafe {
    let _ = controller.setComponentHandler(handler.ptr() as *mut IComponentHandler);
  }
  Ok(())
}

fn enumerate_buses(component: &ComPtr<IComponent>) -> Vec<Vst3BusInfo> {
  let mut buses = Vec::new();

  for media_type in [MediaTypes_::kAudio as i32, MediaTypes_::kEvent as i32] {
    for direction in [BusDirections_::kInput as i32, BusDirections_::kOutput as i32] {
      let count = unsafe { component.getBusCount(media_type, direction) };
      for index in 0..count {
        let mut info = BusInfo {
          mediaType: 0,
          direction: 0,
          channelCount: 0,
          name: [0; 128],
          busType: 0,
          flags: 0,
        };
        if unsafe { component.getBusInfo(media_type, direction, index, &mut info) } != kResultOk {
          continue;
        }

        buses.push(Vst3BusInfo {
          media_type: if media_type == MediaTypes_::kAudio as i32 {
            "audio".to_string()
          } else {
            "event".to_string()
          },
          direction: if direction == BusDirections_::kInput as i32 {
            "input".to_string()
          } else {
            "output".to_string()
          },
          index,
          channels: info.channelCount,
          name: read_wide_string(&info.name),
          active_by_default: (info.flags & BusInfo_::BusFlags_::kDefaultActive as u32) != 0,
        });
      }
    }
  }

  buses
}

fn enumerate_parameters(controller: Option<&ComPtr<IEditController>>) -> Vec<Vst3ParameterInfo> {
  let Some(controller) = controller else {
    return Vec::new();
  };

  let mut parameters = Vec::new();
  let count = unsafe { controller.getParameterCount() };
  for index in 0..count {
    let mut info = ParameterInfo {
      id: 0,
      title: [0; 128],
      shortTitle: [0; 128],
      units: [0; 128],
      stepCount: 0,
      defaultNormalizedValue: 0.0,
      unitId: 0,
      flags: 0,
    };
    if unsafe { controller.getParameterInfo(index, &mut info) } != kResultOk {
      continue;
    }

    parameters.push(Vst3ParameterInfo {
      id: info.id as u32,
      title: read_wide_string(&info.title),
      units: read_wide_string(&info.units),
      step_count: info.stepCount,
      default_normalized_value: info.defaultNormalizedValue,
      flags: info.flags,
    });
  }

  parameters
}

fn enumerate_programs(controller: Option<&ComPtr<IEditController>>) -> Vec<Vst3ProgramInfo> {
  let Some(controller) = controller else {
    return Vec::new();
  };

  let Some(unit_info) = controller.cast::<IUnitInfo>() else {
    return Vec::new();
  };

  let mut programs = Vec::new();
  let count = unsafe { unit_info.getProgramListCount() };
  for index in 0..count {
    let mut info = ProgramListInfo {
      id: 0,
      name: [0; 128],
      programCount: 0,
    };
    if unsafe { unit_info.getProgramListInfo(index, &mut info) } != kResultOk {
      continue;
    }

    programs.push(Vst3ProgramInfo {
      list_id: info.id,
      name: read_wide_string(&info.name),
      program_count: info.programCount,
    });
  }

  programs
}

fn prepare_bus_layout(component: &ComPtr<IComponent>) -> BusLayout {
  BusLayout {
    audio_inputs: collect_buses(component, MediaTypes_::kAudio as i32, BusDirections_::kInput as i32),
    audio_outputs: collect_buses(component, MediaTypes_::kAudio as i32, BusDirections_::kOutput as i32),
    event_inputs: collect_buses(component, MediaTypes_::kEvent as i32, BusDirections_::kInput as i32),
  }
}

fn collect_buses(component: &ComPtr<IComponent>, media_type: i32, direction: i32) -> Vec<BusInfo> {
  let mut buses = Vec::new();
  let count = unsafe { component.getBusCount(media_type, direction) };
  for index in 0..count {
    let mut info = BusInfo {
      mediaType: 0,
      direction: 0,
      channelCount: 0,
      name: [0; 128],
      busType: 0,
      flags: 0,
    };
    if unsafe { component.getBusInfo(media_type, direction, index, &mut info) } == kResultOk {
      buses.push(info);
    }
  }
  buses
}

fn activate_buses(component: &ComPtr<IComponent>, bus_layout: &BusLayout) {
  for (index, _) in bus_layout.audio_inputs.iter().enumerate() {
    let _ = unsafe { component.activateBus(MediaTypes_::kAudio as i32, BusDirections_::kInput as i32, index as i32, 1) };
  }
  for (index, _) in bus_layout.audio_outputs.iter().enumerate() {
    let _ = unsafe { component.activateBus(MediaTypes_::kAudio as i32, BusDirections_::kOutput as i32, index as i32, 1) };
  }
  for (index, _) in bus_layout.event_inputs.iter().enumerate() {
    let _ = unsafe { component.activateBus(MediaTypes_::kEvent as i32, BusDirections_::kInput as i32, index as i32, 1) };
  }
}

fn configure_speaker_arrangements(processor: &ComPtr<IAudioProcessor>, bus_layout: &BusLayout) -> Result<(), String> {
  let mut inputs = bus_layout
    .audio_inputs
    .iter()
    .map(|bus| speaker_arrangement_for_channels(bus.channelCount))
    .collect::<Result<Vec<_>, _>>()?;
  let mut outputs = bus_layout
    .audio_outputs
    .iter()
    .map(|bus| speaker_arrangement_for_channels(bus.channelCount))
    .collect::<Result<Vec<_>, _>>()?;

  unsafe {
    check_result(
      processor.setBusArrangements(
        if inputs.is_empty() { ptr::null_mut() } else { inputs.as_mut_ptr() },
        inputs.len() as i32,
        if outputs.is_empty() { ptr::null_mut() } else { outputs.as_mut_ptr() },
        outputs.len() as i32,
      ),
      "setBusArrangements",
    )?;
  }

  Ok(())
}

fn speaker_arrangement_for_channels(channel_count: i32) -> Result<SpeakerArrangement, String> {
  match channel_count {
    0 => Ok(0),
    1 => Ok(SpeakerArr::kMono),
    2 => Ok(SpeakerArr::kStereo),
    _ => Err(format!("Unsupported audio bus channel count: {channel_count}")),
  }
}

fn make_note_on_event(pitch: i16, velocity: f32, sample_offset: i32) -> Event {
  Event {
    busIndex: 0,
    sampleOffset: sample_offset,
    ppqPosition: 0.0,
    flags: Event_::EventFlags_::kIsLive as u16,
    r#type: Event_::EventTypes_::kNoteOnEvent as u16,
    __field0: Event__type0 {
      noteOn: NoteOnEvent {
        channel: 0,
        pitch,
        tuning: 0.0,
        velocity,
        length: 0,
        noteId: -1,
      },
    },
  }
}

fn make_note_off_event(pitch: i16, sample_offset: i32) -> Event {
  Event {
    busIndex: 0,
    sampleOffset: sample_offset,
    ppqPosition: 0.0,
    flags: Event_::EventFlags_::kIsLive as u16,
    r#type: Event_::EventTypes_::kNoteOffEvent as u16,
    __field0: Event__type0 {
      noteOff: NoteOffEvent {
        channel: 0,
        pitch,
        velocity: 0.0,
        noteId: -1,
        tuning: 0.0,
      },
    },
  }
}

fn write_wav_file(output_path: &str, sample_rate: f64, samples: &[f32]) -> Result<(), String> {
  let path = PathBuf::from(output_path);
  if let Some(parent) = path.parent() {
    fs::create_dir_all(parent)
      .map_err(|error| format!("Failed to create render output directory: {error}"))?;
  }

  let spec = WavSpec {
    channels: 2,
    sample_rate: sample_rate.round() as u32,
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

fn check_result(result: tresult, action: &str) -> Result<(), String> {
  if result == kResultOk || result == kResultTrue {
    Ok(())
  } else {
    Err(format!("{action} failed with VST3 result 0x{:08x}.", result as u32))
  }
}

fn cid_to_string(cid: &TUID) -> String {
  cid.iter()
    .map(|byte| format!("{:02X}", *byte as u8))
    .collect::<Vec<_>>()
    .join("")
}

fn read_char8_string(input: &[c_char]) -> String {
  let bytes = input
    .iter()
    .take_while(|value| **value != 0)
    .map(|value| *value as u8)
    .collect::<Vec<_>>();
  String::from_utf8_lossy(&bytes).trim().to_string()
}

fn read_wide_string(input: &[TChar]) -> String {
  let units = input
    .iter()
    .take_while(|value| **value != 0)
    .map(|value| *value as u16)
    .collect::<Vec<_>>();
  String::from_utf16_lossy(&units).trim().to_string()
}

fn write_wide_string(src: &str, dst: &mut [TChar]) {
  let mut length = 0usize;
  for (unit, slot) in src.encode_utf16().zip(dst.iter_mut()) {
    *slot = unit as TChar;
    length += 1;
  }

  if length < dst.len() {
    dst[length] = 0;
  } else if let Some(last) = dst.last_mut() {
    *last = 0;
  }
}

struct OwnedAudioBusBuffers {
  buffers: Vec<Vec<f32>>,
  channel_ptrs: Vec<*mut f32>,
  vst3_buffer: AudioBusBuffers,
}

unsafe impl Send for OwnedAudioBusBuffers {}

impl OwnedAudioBusBuffers {
  fn new(channel_count: usize, frame_count: usize, mark_silence: bool) -> Self {
    let mut buffers = (0..channel_count)
      .map(|_| vec![0.0_f32; frame_count])
      .collect::<Vec<_>>();
    let channel_ptrs = buffers.iter_mut().map(|buffer| buffer.as_mut_ptr()).collect::<Vec<_>>();
    let silence_flags = if mark_silence && channel_count > 0 {
      (1_u64 << channel_count) - 1
    } else {
      0
    };

    let vst3_buffer = AudioBusBuffers {
      numChannels: channel_count as i32,
      silenceFlags: silence_flags,
      __field0: AudioBusBuffers__type0 {
        channelBuffers32: channel_ptrs.as_ptr() as *mut *mut Sample32,
      },
    };

    Self {
      buffers,
      channel_ptrs,
      vst3_buffer,
    }
  }

  fn as_vst3(&mut self) -> AudioBusBuffers {
    self.vst3_buffer.__field0 = AudioBusBuffers__type0 {
      channelBuffers32: self.channel_ptrs.as_mut_ptr(),
    };
    self.vst3_buffer
  }

  fn prepare_for_process(&mut self, frames: usize, mark_silence: bool) {
    for buffer in &mut self.buffers {
      buffer[..frames].fill(0.0);
    }
    self.vst3_buffer.silenceFlags = if mark_silence && !self.buffers.is_empty() {
      (1_u64 << self.buffers.len()) - 1
    } else {
      0
    };
  }

  fn write_interleaved_stereo(&mut self, input: &[f32], frames: usize) {
    if self.buffers.is_empty() {
      return;
    }

    for frame_index in 0..frames {
      let input_index = frame_index * 2;
      self.buffers[0][frame_index] = input[input_index];
      if self.buffers.len() > 1 {
        self.buffers[1][frame_index] = input[input_index + 1];
      }
    }

    self.vst3_buffer.silenceFlags = 0;
  }

  fn sample(&self, channel: usize, frame_index: usize) -> f32 {
    self
      .buffers
      .get(channel)
      .and_then(|buffer| buffer.get(frame_index))
      .copied()
      .unwrap_or(0.0)
  }

  fn channel_count(&self) -> usize {
    self.buffers.len()
  }
}

struct HostApplication;

impl Class for HostApplication {
  type Interfaces = (IHostApplication,);
}

impl IHostApplicationTrait for HostApplication {
  unsafe fn getName(&self, name: *mut String128) -> tresult {
    write_wide_string("DAW Host Probe", &mut *name);
    kResultOk
  }

  unsafe fn createInstance(&self, _cid: *mut TUID, _iid: *mut TUID, obj: *mut *mut c_void) -> tresult {
    *obj = ptr::null_mut();
    kNoInterface
  }
}

struct ComponentHandler;

impl Class for ComponentHandler {
  type Interfaces = (IComponentHandler,);
}

impl IComponentHandlerTrait for ComponentHandler {
  unsafe fn beginEdit(&self, _id: ParamID) -> tresult {
    kResultOk
  }

  unsafe fn performEdit(&self, _id: ParamID, _value_normalized: ParamValue) -> tresult {
    kResultOk
  }

  unsafe fn endEdit(&self, _id: ParamID) -> tresult {
    kResultOk
  }

  unsafe fn restartComponent(&self, _flags: int32) -> tresult {
    kResultOk
  }
}

struct SimpleEventList {
  events: RefCell<Vec<Event>>,
}

impl SimpleEventList {
  fn new(events: Vec<Event>) -> Self {
    Self {
      events: RefCell::new(events),
    }
  }
}

impl Class for SimpleEventList {
  type Interfaces = (IEventList,);
}

impl IEventListTrait for SimpleEventList {
  unsafe fn getEventCount(&self) -> int32 {
    self.events.borrow().len() as i32
  }

  unsafe fn getEvent(&self, index: int32, event: *mut Event) -> tresult {
    let Some(value) = self.events.borrow().get(index as usize).copied() else {
      return kInvalidArgument;
    };
    *event = value;
    kResultOk
  }

  unsafe fn addEvent(&self, event: *mut Event) -> tresult {
    self.events.borrow_mut().push(*event);
    kResultOk
  }
}

#[derive(Default)]
struct MemoryStream {
  buffer: RefCell<Vec<u8>>,
  cursor: RefCell<usize>,
}

impl Class for MemoryStream {
  type Interfaces = (IBStream,);
}

impl IBStreamTrait for MemoryStream {
  unsafe fn read(&self, buffer: *mut c_void, num_bytes: i32, num_bytes_read: *mut i32) -> tresult {
    if buffer.is_null() || num_bytes < 0 {
      return kInvalidArgument;
    }

    let bytes = self.buffer.borrow();
    let mut cursor = self.cursor.borrow_mut();
    let available = bytes.len().saturating_sub(*cursor);
    let read_len = available.min(num_bytes as usize);
    ptr::copy_nonoverlapping(bytes.as_ptr().add(*cursor), buffer.cast::<u8>(), read_len);
    *cursor += read_len;

    if !num_bytes_read.is_null() {
      *num_bytes_read = read_len as i32;
    }

    kResultOk
  }

  unsafe fn write(&self, buffer: *mut c_void, num_bytes: i32, num_bytes_written: *mut i32) -> tresult {
    if buffer.is_null() || num_bytes < 0 {
      return kInvalidArgument;
    }

    let input = std::slice::from_raw_parts(buffer.cast::<u8>(), num_bytes as usize);
    let mut bytes = self.buffer.borrow_mut();
    let mut cursor = self.cursor.borrow_mut();
    let end = *cursor + input.len();
    if end > bytes.len() {
      bytes.resize(end, 0);
    }
    bytes[*cursor..end].copy_from_slice(input);
    *cursor = end;

    if !num_bytes_written.is_null() {
      *num_bytes_written = input.len() as i32;
    }

    kResultOk
  }

  unsafe fn seek(&self, pos: i64, mode: i32, result: *mut i64) -> tresult {
    let len = self.buffer.borrow().len() as i64;
    let base = match mode {
      IBStream_::IStreamSeekMode_::kIBSeekSet => 0,
      IBStream_::IStreamSeekMode_::kIBSeekCur => *self.cursor.borrow() as i64,
      IBStream_::IStreamSeekMode_::kIBSeekEnd => len,
      _ => return kInvalidArgument,
    };
    let next = cmp::max(0, base.saturating_add(pos)) as usize;
    *self.cursor.borrow_mut() = next;
    if !result.is_null() {
      *result = next as i64;
    }
    kResultOk
  }

  unsafe fn tell(&self, pos: *mut i64) -> tresult {
    if pos.is_null() {
      return kInvalidArgument;
    }
    *pos = *self.cursor.borrow() as i64;
    kResultOk
  }
}

struct SimpleParamValueQueue {
  parameter_id: ParamID,
  points: RefCell<Vec<(i32, ParamValue)>>,
}

impl SimpleParamValueQueue {
  fn new(parameter_id: ParamID, points: Vec<(i32, ParamValue)>) -> Self {
    Self {
      parameter_id,
      points: RefCell::new(points),
    }
  }
}

impl Class for SimpleParamValueQueue {
  type Interfaces = (IParamValueQueue,);
}

impl IParamValueQueueTrait for SimpleParamValueQueue {
  unsafe fn getParameterId(&self) -> ParamID {
    self.parameter_id
  }

  unsafe fn getPointCount(&self) -> int32 {
    self.points.borrow().len() as i32
  }

  unsafe fn getPoint(&self, index: int32, sample_offset: *mut int32, value: *mut ParamValue) -> tresult {
    let Some((point_sample_offset, point_value)) = self.points.borrow().get(index as usize).copied() else {
      return kInvalidArgument;
    };

    *sample_offset = point_sample_offset;
    *value = point_value;
    kResultOk
  }

  unsafe fn addPoint(&self, sample_offset: int32, value: ParamValue, index: *mut int32) -> tresult {
    let mut points = self.points.borrow_mut();
    points.push((sample_offset, value));
    if !index.is_null() {
      *index = (points.len() - 1) as i32;
    }
    kResultOk
  }
}

struct SimpleParameterChanges {
  queues: RefCell<Vec<ComPtr<IParamValueQueue>>>,
}

impl SimpleParameterChanges {
  fn new(changes: Vec<PendingParameterChange>) -> Self {
    let mut grouped = HashMap::<u32, Vec<(i32, ParamValue)>>::new();
    for change in changes {
      grouped
        .entry(change.parameter_id)
        .or_default()
        .push((change.sample_offset, change.normalized_value));
    }

    let mut parameter_ids = grouped.keys().copied().collect::<Vec<_>>();
    parameter_ids.sort_unstable();

    let queues = parameter_ids
      .into_iter()
      .filter_map(|parameter_id| {
        let mut points = grouped.remove(&parameter_id).unwrap_or_default();
        points.sort_by_key(|(sample_offset, _)| *sample_offset);
        let queue_wrapper = ComWrapper::new(SimpleParamValueQueue::new(parameter_id, points));
        queue_wrapper.to_com_ptr::<IParamValueQueue>()
      })
      .collect::<Vec<_>>();

    Self {
      queues: RefCell::new(queues),
    }
  }
}

impl Class for SimpleParameterChanges {
  type Interfaces = (IParameterChanges,);
}

impl IParameterChangesTrait for SimpleParameterChanges {
  unsafe fn getParameterCount(&self) -> int32 {
    self.queues.borrow().len() as i32
  }

  unsafe fn getParameterData(&self, index: int32) -> *mut IParamValueQueue {
    let queues = self.queues.borrow();
    let Some(queue) = queues.get(index as usize) else {
      return ptr::null_mut();
    };

    queue.ptr() as *mut IParamValueQueue
  }

  unsafe fn addParameterData(&self, id: *const ParamID, index: *mut int32) -> *mut IParamValueQueue {
    if id.is_null() {
      return ptr::null_mut();
    }

    let parameter_id = *id;
    let queue_wrapper = ComWrapper::new(SimpleParamValueQueue::new(parameter_id, Vec::new()));
    let Some(queue_ptr) = queue_wrapper.to_com_ptr::<IParamValueQueue>() else {
      return ptr::null_mut();
    };

    let mut queues = self.queues.borrow_mut();
    queues.push(queue_ptr);
    if !index.is_null() {
      *index = (queues.len() - 1) as i32;
    }

    queues.last().map(|queue| queue.ptr() as *mut IParamValueQueue).unwrap_or(ptr::null_mut())
  }
}
