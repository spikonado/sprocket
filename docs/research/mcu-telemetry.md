# MCU telemetry into Sprocket and Rerun

Research checked against upstream documentation and source on 2026-12-07. This is a proposal, not an implemented feature or a hardware benchmark.

## Recommendation

Build a **local telemetry bridge**, with a small firmware library where needed. Keep acquisition, recording, agent queries, and visualization separate.

1. Reuse a device's existing protocol first. Do not add Sprocket firmware instrumentation to a working ROS 2, micro-ROS, or MAVLink system just to read its data.
2. For new Arduino-style projects, prove the workflow with Teleplot-compatible serial text. It already supports numbers, units, timestamps, logs, and richer robot data. A low-rate demo does not need a new binary protocol.
3. For timing-sensitive firmware, offer a bounded, allocation-free C telemetry library with thin framework wrappers. Use nanopb for serialization, with explicit serial framing and integrity checks. Do not implement another serializer.
4. Record accepted source messages locally in MCAP. Feed the same acquisition stream through explicit mappings into Rerun for live inspection. Generate `.rrd` exports when useful rather than keeping two permanent copies by default.
5. Reuse Rerun's existing MCP and query APIs for agent inspection where they suffice. Add Sprocket-specific tools for device/capture ownership and only the missing queries or event notifications. Do not put a high-rate telemetry stream into the conversation or Convex.

Rerun is the right visualization component, but it should not define the MCU's wire protocol or be the only way Sprocket can access measurements.

```mermaid
flowchart LR
    MCU["MCU: existing protocol or small telemetry SDK"] -->|"USB CDC / UART first"| Bridge["Local host: one device connection"]
    Robot["Existing ROS 2 / MAVLink system"] -->|"protocol adapter"| Bridge
    Bridge -->|"source messages + schemas + metadata"| MCAP["MCAP recording"]
    Bridge -->|"bounded query window + events"| Agent["Sprocket agent tools"]
    Bridge -->|"typed visualization mapping"| Rerun["Rerun SDK on host"]
    MCAP -->|"replay"| Agent
    MCAP -->|"replay through same mapping"| Rerun
    Rerun --> Viewer["Native viewer first; embedded viewer later"]
    Rerun --> Export["Optional .rrd export"]
```

## What the user should be able to do

Ask Sprocket to instrument a controller, flash it, capture a run, and answer questions such as:

- Did motor current exceed the limit before or after the encoder stopped changing?
- Compare requested and measured speed over the last acceleration ramp.
- Show the IMU orientation with the robot model, synchronized with faults and sensor values.
- Record the next test and compare it with the previous firmware build.

This needs sample timestamps, units, coordinate frames, firmware identity, loss reporting, recording, and programmatic data access. A serial terminal alone cannot provide those reliably. Conversely, not every board needs a robotics middleware stack.

## Existing Sprocket support

The inspected tree already has machine-side service lifecycle management in `crates/sprocket-host`, authenticated HTTP/WebSocket routes in `crates/sprocket-server`, agent tools and integration dispatch in `crates/sprocket-agent`, and integration bundles under `integrations/`.

There is no dedicated MCU telemetry, serial acquisition, MCAP, MAVLink, or Rerun integration in the searched host, agent, server, integration, and documentation paths. Existing hardware documentation covers design and firmware/flashing tools, not a structured measurement pipeline.

Use these boundaries:

| Area                    | Responsibility                                                                                     |
| ----------------------- | -------------------------------------------------------------------------------------------------- |
| Firmware package        | Capture timestamped, typed measurements without disrupting the controller                          |
| `sprocket-host`         | Own device connections and capture sessions; record and replay; keep bounded query data            |
| `sprocket-server`       | Authenticate device/session operations and serve recordings or viewer connections                  |
| Agent integration/tools | Discover signals, capture, query, watch conditions, and open recordings                            |
| Web/desktop UI          | Capture status, loss warnings, recording links, and eventually an embedded Rerun viewer            |
| Convex                  | Optional small session metadata and explicitly shared recording references, not individual samples |

A proof of concept can be a host script invoked through existing command tools. A built-in capture must outlive an individual tool call or agent turn. It should not depend on the browser staying open.

## Alternatives and when to use them

These tools solve different layers. MCAP is a file container, not a firmware transport. Rerun and Foxglove SDKs are primarily host-side visualization/recording tools. nanopb and CBOR encode messages but do not provide device discovery, framing, or session management.

| Option                     | Best use                                                                         | Why it is not the universal default                                                                                       |
| -------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Teleplot-compatible text   | Fastest useful Arduino/ESP32/Pico prototype; reuse existing `>name:value` output | Text bandwidth and formatting costs; the Arduino client's `nonBlocking()` is a no-op, not a real-time guarantee           |
| Small C SDK using nanopb   | New bare-metal/RTOS projects needing bounded memory and known message types      | Sprocket must maintain a small envelope, transport integration, and host decoder                                          |
| CBOR or MessagePack        | Projects already using them; dynamic structured messages                         | Still need bounds, a schema/semantic contract, framing, and integrity; adding a second default encoder buys little        |
| micro-ROS / Micro XRCE-DDS | MCU already belongs to a ROS 2 graph                                             | Agent/middleware, message generation, QoS and resource configuration are unnecessary for a simple sensor sketch           |
| MAVLink 2                  | Existing autopilots and robots using MAVLink                                     | Reuse its dialect and transport. Do not replace it with generic scalar messages or silently activate commands             |
| defmt + RTT / probe-rs     | Embedded Rust diagnostics with an attached debug probe                           | Often needs the matching ELF and probe support; not a universal C/Arduino or field transport                              |
| Zephyr logging             | Existing Zephyr firmware logs and diagnostics                                    | Dictionary decoding can depend on build artifacts; text logs do not by themselves describe robot geometry or signal units |
| Foxglove SDK + MCAP        | Host-side recording and Foxglove viewing; strong alternate ecosystem             | Does not remove the need for a small MCU transport; not required to use the MCAP format                                   |
| Rerun SDK directly         | Linux robot/companion computer already able to run a supported SDK               | Not the small, portable, bare-metal firmware library this proposal needs                                                  |
| MQTT / OpenTelemetry       | Existing networked IoT fleet or service observability                            | Brokers/network stacks and service-oriented data models are not necessary for a USB-connected controller                  |

### Teleplot deserves a real trial before custom firmware work

Current upstream Teleplot has an Arduino client, not merely a desktop plotter. Its documentation describes no heap or C++ standard-library dependency, static tables, periodic metadata resend, timestamps since boot, and approximately 0.6 KB object memory on AVR or 5 KB with default non-AVR tables. Those are upstream figures, not measurements of a Sprocket integration. [1]

However, its Arduino implementation sends through `Print::write`, says not to call it from interrupts, and accepts `nonBlocking()` without implementing it. Transport writes may block. Its parameter/action support also introduces a command path that a read-only Sprocket adapter must not activate. [1]

Use it to validate user value with low-rate measurements in a noncritical loop. Do not market that as safe instrumentation inside a motor-control interrupt. Freeze the supported protocol subset and pin a tested release or commit. Add richer Teleplot messages only when a project needs them.

### Why nanopb for the bounded library

nanopb is an ANSI C Protocol Buffers implementation intended for constrained systems. Its `.options` configuration can bound strings and repeated fields and generate static storage. Its documented runtime code footprint is roughly 5–20 KB, with roughly 1 KB of stack plus message storage, depending on configuration and platform. These are indicative upstream numbers, not a budget guarantee for this SDK. [2]

One `.proto` definition can generate MCU C and host decoders. The host can retain a descriptor set in recordings, avoiding an undocumented stream that only one firmware build can decode. Protobuf does not frame messages, timestamp samples, validate units, or guarantee bounded runtime by itself.

Start with Sprocket-owned message types for scalar values, vectors, quaternion orientation, text events, signal definitions, session identity, and transport statistics. Do not start with arbitrary uploaded schemas, reflection on the MCU, or a general RPC framework. Add custom message support when a real project needs it.

## Proposed firmware contract

The following API names are illustrative, not existing APIs:

```c
sp_sample_f32(&telemetry, SIGNAL_MOTOR_CURRENT_A, sample_time_us, current_a);
sp_sample_vec3(&telemetry, SIGNAL_ACCEL_MPS2, sample_time_us, ax, ay, az);
sp_event(&telemetry, sample_time_us, EVENT_OVERCURRENT);
sp_poll(&telemetry);
```

Generate identifiers and signal metadata from one definition. Avoid repeated name strings in every sample. A C++/Arduino wrapper can add convenient names without changing the wire format.

### Runtime rules

- No heap, OS, networking stack, cloud credentials, or Rerun dependency in the core.
- Caller-supplied fixed buffers. Maximum frame size and signal count are build-time bounds.
- A sample call either enqueues a bounded record or returns a full/drop result. It never waits for USB, a viewer, or the host.
- Drain the queue from a low-priority task or main loop using a nonblocking transport adapter. A nonblocking queue over blocking `printf` is not a nonblocking design.
- Specify supported producers. Begin with one producer and one consumer. Do not imply interrupt or multicore safety without implementing and measuring it.
- Queue overflow increments a counter. Sequence numbers and device counters distinguish firmware drops from link/parser loss and downstream viewer drops.
- With the host absent, sampling continues with bounded memory and documented loss. The controller never waits for a connection.
- Resend session/signal metadata periodically or on an explicit metadata request so a host can attach after boot. No persistent flash writes per sample.
- Store stable build identity and optional matching ELF reference for debugging. Do not require an ELF just to decode ordinary telemetry.

Offer CMake/plain C first, then Arduino/PlatformIO wrappers. ESP-IDF and Zephyr adapters should use their existing UART/USB and scheduler facilities. Do not bundle another USB stack. Add a Rust `no_std` client after the wire contract settles if demand warrants it.

### Binary framing

For a dedicated UART or USB CDC byte stream, a reasonable candidate is:

```text
COBS(versioned envelope + protobuf payload + CRC) + 0x00
```

The envelope needs session/boot identity, sequence, and source timestamp semantics. Freeze the CRC variant, coverage, byte order, maximum decoded length, sequence wrap behavior, and malformed-frame recovery in the specification before implementation. COBS provides delimiter recovery, not integrity. CRC detects accidental corruption, not malicious devices.

Do not mix arbitrary `printf` lines into this binary channel. Use a separate CDC interface/UART or encode text events in the same protocol. Keep Teleplot/text and binary as explicitly selected adapters, not heuristic parsing of an arbitrary console.

No reliable retransmission protocol in v1. Live measurements can be best effort with visible loss. A later application that requires lossless capture needs bandwidth admission, adequate buffering or device storage, and explicit delivery semantics. A retry flag cannot make a disconnected MCU lossless.

### Transport order

1. USB CDC or UART through an existing USB-to-UART adapter. Keep board-specific details outside the core.
2. Existing ROS 2/MAVLink transport adapters when demanded by a project.
3. RTT for probe-based development workflows.
4. Network transport for Wi-Fi/Ethernet boards only when useful. A trusted local link is not a security model for a wireless network.

Do not make browser Web Serial the primary acquisition path. The local host already exists, has filesystem and tool access, and works while the browser is closed or viewing another machine. Browser serial can remain an optional quick-start path.

## Time and robotics semantics

Record **measurement time on the device**, not just the instant USB data arrives. Maintain host receive time separately.

| Field/metadata                                                         | Why it matters                                                 |
| ---------------------------------------------------------------------- | -------------------------------------------------------------- |
| Device identity and boot/session identity                              | Reconnects and reboots must not combine unrelated time origins |
| Monotonic source ticks and tick frequency                              | Sample timing without requiring an RTC or NTP                  |
| Host monotonic receive time and UTC capture anchor                     | Arrival latency, ordering, and human-readable recording time   |
| Sequence and drop counters                                             | Gaps must be visible rather than interpreted as steady signals |
| Units, axes, quaternion convention, frame relationships                | Prevent plausible but incorrect robot visualizations           |
| Firmware/build ID, signal schema version, calibration/config reference | Explain differences between runs                               |

Prefer a 64-bit monotonic microsecond clock where available. A 32-bit microsecond timer wraps after about 71.6 minutes; adapters must extend it correctly or report a new time segment. Reboot detection cannot rely only on a timestamp going backwards.

One board can initially be plotted on its own boot-relative timeline. Correlating MCU data with a host camera or another board needs clock alignment. Add ping/pong clock exchanges, retain source times, estimate offset and drift, and report uncertainty. USB buffering and asymmetric delays mean this is approximate. Use hardware triggers or hardware timestamping when tight synchronization is a requirement.

Never concatenate post-reboot boot-relative timestamps onto the old device timeline without an explicit segment. In Rerun, use separate boot-relative timelines/recordings as appropriate and a separately derived common capture timeline for cross-device inspection. Document the approximation. Preserve frame conventions explicitly rather than guessing east-north-up versus north-east-down axes or quaternion component order.

## Rerun integration

Run the supported Python, Rust, or C++ SDK on the host. Rerun's desktop/server-oriented SDK and Arrow-backed data model should not be transplanted onto a small MCU. [3]

Use Python for the first bridge experiment because serial acquisition and visualization mappings are easy to inspect. For a built-in Sprocket service, prefer Rust to fit the current host and avoid a permanent Python service dependency. Do not ship two implementations of the protocol indefinitely.

### Map semantics, not just bytes

| Source measurement                           | Rerun representation                                                 |
| -------------------------------------------- | -------------------------------------------------------------------- |
| Current, temperature, voltage, encoder speed | Scalar time series, with separate entity paths and units/labels      |
| IMU axes                                     | Three scalar series; add spatial vectors only when useful            |
| Orientation/pose                             | Rotation/transform with an explicit parent frame and axes convention |
| Faults/state transitions                     | Text/event data, plus scalar state where useful for plots            |
| Static geometry and frame definitions        | Static entities/transforms, logged once per applicable recording     |
| Camera/point cloud from a companion computer | Image/point-cloud archetypes on the aligned capture timeline         |

Build this mapping once and use it for live data and replay. A generic Protobuf payload inside MCAP does not automatically become a meaningful Rerun 3D visualization. Standard ROS/MCAP loaders can reduce adapter work, but custom Sprocket messages still need explicit mappings and version tests.

### Supported ingestion and recording paths

The current Rust SDK exposes `RecordingStreamBuilder::save`, `connect_grpc`, `serve_grpc`, and `set_sinks`. Use SDK calls rather than manually constructing Rerun's internal gRPC/Arrow protocol. Pin SDK and viewer versions together. [4]

`serve_grpc` keeps a memory history for viewers. Its documented behavior is to discard the earliest temporal data once the configured memory limit is reached; static data is not evicted by that limit. This is **not durable recording**. Bound signal/entity cardinality as well as the temporal buffer. [4]

If recording `.rrd` while serving live data, configure the supported multiple-sink facility for the pinned SDK. Do not assume that calling `save()` followed by a connection method tees data. Sink failures and slow consumers still need a tested policy.

Initially open the native Rerun viewer or a separately served viewer. Embed later using `@rerun-io/web-viewer`, or its React wrapper where appropriate. The current web API supports file URLs, live Rerun gRPC URLs, viewer events, and playback control. Some control APIs remain experimental. Disable viewer analytics explicitly with `analytics: "off"` for the local integration. [11]

Remote viewing needs an authenticated proxy or supported authenticated endpoint, not an exposed host-local gRPC port. The current web viewer supports bearer tokens via `fallbackToken` or `setCredentials`, but not arbitrary custom HTTP headers. Do not assume Sprocket's existing auth headers or cookies will work unchanged. Use a tested token-verifying proxy or short-lived recording URLs, enforce the Sprocket origin, and keep upstream servers loopback-only. Validate TLS, Electron CSP, GPU/memory behavior, and WebAssembly requirements before promising an embedded experience. [11]

No hosted Rerun service is needed for local capture and viewing. Rerun's repository is dual MIT/Apache-2.0; MCAP and Teleplot are MIT; nanopb uses the permissive zlib-style license. Review notices and the exact distributed artifacts separately from commercial hosting terms. The firmware SDK also needs an explicit license decision: a permissive license such as MIT or Apache-2.0 would avoid imposing Sprocket's repository-wide FSL terms on user firmware. Do not copy firmware code out of this repository without resolving that boundary. [1, 2, 3, 5]

### Reuse Rerun's agent integration

Current Rerun already ships a stdio MCP server through `rerun mcp`. It can inspect/control an open viewer, change layouts, inspect transforms, and query recordings through a catalog. It can run with a headless viewer or use Rerun DB Local. This fits Sprocket's existing CLI/MCP integration bundles and avoids rebuilding viewer-control tools. Start with `rerun mcp --catalog-read-only` and review the remaining tools individually, since catalog read-only mode is not a blanket restriction on viewer settings. [12]

Rerun also exposes Python DataFusion/Arrow queries and direct `.rrd` reading, plus Rust query support. Evaluate those before creating a Sprocket time-series query engine. Apply entity/time/segment filters and aggregation before returning data to the agent. Do not silently carry the viewer's latest-value fill behavior into statistical queries: filled values are not new measurements. [13]

MCP does not replace serial ownership, capture lifecycle, source-loss accounting, or firmware instrumentation. Its exact live-query coverage and resource bounds must be tested for the pinned version. If Rerun's existing query path covers the initial product, omit the custom live query cache and use source-MCAP queries only for questions that need unmapped/raw data.

## Recording and agent access

MCAP is a good source recording format because it supports mixed timestamped messages, embedded schemas, indexing, and append-only writing with partial-file recovery. Its registry defines Protobuf schemas as descriptor sets, so the recording can be self-contained. [5]

Record the accepted source messages before visualization-specific conversion. Include source timestamps, boot identity, sequence/loss information, firmware ID, signal metadata, and the mapping version. Store host timing in a documented envelope or companion channel. Do not put boot-relative microseconds directly into a field consumers interpret as Unix nanoseconds.

MCAP's `log_time` can represent host receive UTC and `publish_time` the estimated source UTC only when that estimate exists. Otherwise use a documented fallback and preserve the original monotonic source time independently. Readers must be able to distinguish observed and estimated time.

Use the MCAP library's index/chunk support rather than inventing another log format. Rotate captures under an explicit disk budget. A partial file being recoverable does not mean the last unflushed records survive a power failure. Test and document the flush/durability policy.

Use Rerun's bounded/query-filtered inspection path first. If it cannot answer the required live questions, maintain only a bounded live query window. Query source captures through MCAP readers and the same decoder where needed. Do not introduce another time-series database until capture size and actual queries justify one.

Required agent capabilities, reusing Rerun MCP/query APIs rather than adding duplicate tools:

| Operation                | Bounded result                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------- |
| List devices and signals | Identity, capabilities, units, rates, and capture status                              |
| Start/stop capture       | Session ID, selected source, loss policy, and recording path                          |
| Query signal/time range  | Summary or downsampled series, explicit sample/byte limit, gaps and coverage          |
| Watch a condition        | One event when a threshold/window condition occurs, with timeout and capture interval |
| Open/export capture      | Rerun view or `.rrd`, source MCAP reference, and selected interval                    |

Do not sample the conversation at sensor frequency. A 1 kHz stream should yield a compact summary or a selected window, not a thousand tool messages per second. Downsampling plots should preserve extrema and mark gaps so current spikes do not disappear in averages. Keep full accepted samples in the recording when storage permits.

Rerun's built-in MCAP support can already open files, convert them with `rerun mcap convert`, decode Protobuf, and semantically map common ROS 2/Foxglove messages. Use it unchanged for supported existing recordings. For custom telemetry, retain an explicit semantic mapping only where built-in decoding does not provide the intended plots/transforms. Do not implement a general MCAP-to-Rerun converter. [14]

A firmware string is untrusted device data, not an instruction to the agent. Bound parsing, strings, signal count, topic/entity names, and decompression. Do not allow device-controlled paths or automatic code/schema execution.

## Reliability and physical safety

- One host owner per physical connection. UI, agent, and Rerun subscribe to that owner rather than opening the port independently. Enforce ownership across Sprocket processes, not just inside one agent run.
- Enumerate ports without opening all of them. Opening a port or changing DTR/RTS can reset common development boards. Ask which device to attach to and make reset behavior visible.
- Identify devices using available USB metadata plus an explicit firmware handshake. Handle boards without unique USB serial numbers and bootloaders that enumerate differently.
- Coordinate flashing with acquisition: release the port, flash with user approval where needed, then reattach and begin a new boot segment. Do not hold a debugger/programmer hostage with the telemetry reader.
- Bound every stage. Firmware drops rather than blocking control; host parser/writer failures are visible; a slow viewer never blocks acquisition. Expose loss by stage.
- Disk-full or writer failure must change recording status immediately. Continuing a lossy live view must not claim that capture is still complete.
- Reconnect only to the explicitly selected identity. Show disconnect intervals and uncertain identity rather than attaching to another board that inherited the port name.
- Default to read-only telemetry. Metadata/clock requests are not permission for parameter writes or motion commands.
- Robot control, firmware flashing, and actuator tests require their own permissions and physical safety procedures. No hard real-time control or emergency stop should depend on an LLM, browser, Rerun, or cloud availability.

## Scope and delivery plan

### 1. Prove the workflow without a new protocol

Use an available ESP32, Pico, or STM32 board. Instrument low-rate scalar values and timestamped events with Teleplot-compatible text. A local bridge records MCAP and maps data into Rerun. Connect Sprocket to `rerun mcp` and test the existing query APIs before writing query tools. A deterministic simulator supplies the same input when hardware is unavailable.

Demonstrate a complete loop: instrument, capture, visualize, ask a timing question, disconnect the viewer, and replay the recording. This answers whether the integration is useful before committing to firmware packaging and a new wire contract.

### 2. Add the bounded firmware path

Only if the first real projects need guarantees or throughput the existing client cannot meet, implement the minimal C/nanopb core, framed serial adapter, host decoder, and Arduino/CMake packaging. Reuse the capture/query/Rerun path from stage 1. Measure the real cost on representative hardware before stating support or timing guarantees. If the existing client meets the requirements, skip this stage.

### 3. Productize only the needed integrations

Move capture ownership into the host lifecycle, add authenticated tools and recording navigation, and support reconnect/flashing coordination. Add a ROS 2 or MAVLink adapter when a project needs it. Embed the Rerun viewer after the native/separate-viewer flow is proven.

Do not start with BLE, CAN fragmentation, Wi-Fi provisioning, cloud sample storage, remote control, a plugin system, or support for every MCU framework. Keep extension points at the transport and message-mapping boundaries.

### Acceptance evidence before shipping

| Test                                                        | Failure it catches                                                   |
| ----------------------------------------------------------- | -------------------------------------------------------------------- |
| Host/viewer disconnected under maximum supported sampling   | Controller stalls, unbounded firmware memory, hidden loss            |
| Fragmented, corrupt, oversized, and truncated input         | Parser desynchronization, memory exhaustion, false measurements      |
| Device reboot, timer wrap, reconnect, and port reassignment | Merged time origins and capture of the wrong hardware                |
| Slow viewer, full disk, and terminated bridge               | False claims of successful capture; unbounded buffering              |
| Capture replay after firmware/schema changes                | Undecodable records or different live/replay semantics               |
| Two clients and simultaneous flashing                       | Competing readers, unexpected resets, unavailable programmer         |
| Known clock offset/drift with injected delay                | Misleading cross-device timing claims                                |
| Synthetic current spike and known fault ordering            | Downsampling hides the problem or agent answers from incomplete data |

Measure firmware flash, static RAM, stack high-water mark, enqueue worst-case time, drain CPU, sustained wire rate, loss, host memory/disk rate, and end-to-end latency. Separate median/tail latency from clock-alignment uncertainty.

For scale intuition, a hypothetical 32-byte framed sample at 1 kHz needs 32 KB/s. UART at 115200 baud with 8N1 carries at most 11.52 KB/s before protocol overhead, so it cannot sustain that stream. At 921600 baud the corresponding ceiling is 92.16 KB/s, subject to board, driver, and scheduling limits. Native USB CDC throughput is not generally determined by its advertised UART baud setting. These are calculations, not measured throughput.

## Decisions still requiring a real project

- Which MCU/framework, available debug interfaces, and actual sampling rates come first?
- Are losses acceptable, or must the device retain samples when disconnected?
- Is boot-relative timing enough, or must data align with cameras/other controllers? With what accuracy?
- Does the first robot already speak ROS 2, MAVLink, or another established protocol?
- Does the user need local viewing only, or remote sharing of sensitive recordings?

The architecture does not depend on these answers. Firmware packaging, synchronization, and delivery guarantees do.

## Primary sources

1. Teleplot: [repository and protocol overview](https://github.com/nesnes/teleplot), [Arduino client limits and memory](https://github.com/nesnes/teleplot/blob/main/clients/arduino/Teleplot/README.md), [Arduino implementation](https://github.com/nesnes/teleplot/blob/main/clients/arduino/Teleplot/src/Teleplot.h), [license](https://github.com/nesnes/teleplot/blob/main/LICENSE.txt).
2. nanopb: [project](https://github.com/nanopb/nanopb), [technical documentation](https://jpa.kapsi.fi/nanopb/docs/), [bounds, callbacks, and message framing](https://jpa.kapsi.fi/nanopb/docs/concepts.html), [license](https://github.com/nanopb/nanopb/blob/master/LICENSE.txt). [Protobuf schema evolution guidance](https://protobuf.dev/best-practices/dos-donts/).
3. Rerun: [project and license](https://github.com/rerun-io/rerun), [documentation](https://rerun.io/docs).
4. Rerun Rust SDK: [RecordingStreamBuilder](https://docs.rs/rerun/latest/rerun/struct.RecordingStreamBuilder.html), [RecordingStream](https://docs.rs/rerun/latest/rerun/struct.RecordingStream.html). These are moving `latest` references; implementation must pin the actual version.
5. MCAP: [format goals](https://mcap.dev/guides), [encoding/schema registry](https://mcap.dev/spec/registry), [specification](https://mcap.dev/spec), [license](https://github.com/foxglove/mcap/blob/main/LICENSE).
6. micro-ROS: [features and architecture](https://micro.vulcanexus.org/docs/overview/features/), [memory profiling](https://micro.vulcanexus.org/docs/concepts/benchmarking/memo_prof/). Micro XRCE-DDS: [documentation](https://micro-xrce-dds.docs.eprosima.com/en/latest/). The micro-ROS documentation moved from `micro.ros.org` to `micro.vulcanexus.org`.
7. MAVLink: [serialization](https://mavlink.io/en/guide/serialization.html), [packet loss](https://mavlink.io/en/guide/packet_loss.html), [timesync](https://mavlink.io/en/services/timesync.html), [C library](https://github.com/mavlink/c_library_v2).
8. [defmt](https://defmt.ferrous-systems.com/), [probe-rs debugger and RTT](https://probe.rs/docs/tools/debugger/), [Zephyr logging](https://docs.zephyrproject.org/latest/services/logging/index.html).
9. Foxglove: [SDK and MIT license statement](https://docs.foxglove.dev/docs/sdk). MCAP can be used independently of the Foxglove application.
10. Raspberry Pi SDK: [USB stdio implementation contract](https://github.com/raspberrypi/pico-sdk/blob/master/src/rp2_common/pico_stdio_usb/include/pico/stdio_usb.h). Its default USB stdout timeout illustrates why using an existing `printf` path is not a bounded telemetry implementation.
11. Rerun: [embedding and authentication](https://rerun.io/docs/viewer/integrations/embed-web), [JavaScript API](https://ref.rerun.io/docs/js/stable/web-viewer/).
12. Rerun: [MCP server](https://rerun.io/docs/agents/mcp).
13. Rerun: [query data out](https://rerun.io/docs/process/get-data-out).
14. Rerun: [MCAP support, conversion, and decoders](https://rerun.io/docs/convert/working-with-mcap).
