---
name: simulating-pcbs
description: 'Use when simulating a circuit before building it, such as checking voltages, timing, or frequency response of a KiCad schematic or SPICE netlist.'
---

`pcb-sim circuit` runs ngspice on a KiCad schematic or a SPICE netlist and returns a verdict.
Run `pcb-sim circuit --help` for every flag.

## Simulating a circuit

1. Decide what has to be true before the board is built, as limits on numbers: "after 1 ms of startup, the 3.3 V rail stays between 3.2 V and 3.4 V", "the output settles within 2 ms".
2. Find the node names in the netlist. For a schematic, run once with `--analysis '.op'` and read `netlist.cir` in the results directory.
3. Write each number as a SPICE measurement with `--measure`, and each limit with `--check`:

   ```sh
   pcb-sim circuit board.kicad_sch \
     --analysis '.tran 1u 5m' \
     --measure 'tran vmax MAX v(/3v3)' --measure 'tran vmin MIN v(/3v3) FROM=1m' \
     --check 'vmax<3.4' --check 'vmin>3.2'
   ```

4. Read the printed summary. `verdict` is `pass` only when ngspice ran without errors, every measurement found a value, and every check held.
   On `fail`, read `errors` and the `log` it names, fix the cause, and rerun.
5. Look at every PNG in `analyses[].plot` before reporting. A waveform can pass its checks and still ring, clip, or start wrong.

The run is done when the verdict is `pass` and the plots show the behavior the checks describe.

## Inputs

- A `.kicad_sch` goes through `kicad-cli sch export netlist --format spice`, so the KiCad integration must be installed.
  Resistors, capacitors, inductors, and the sources in KiCad's `Simulation_SPICE` library simulate as they are.
  Every other part needs a model in its `Sim.Library` and `Sim.Name` fields, or `Sim.Enable` set to `0` to leave it out.
  Take models from the part maker's site and check the pin order in the `.subckt` line against the symbol's `Sim.Pins`.
- Any other file is read as a SPICE netlist. Relative `.include` paths resolve from the input's directory.
- Analyses and `.meas` lines already in the input run too.

## Results

Results go to `--out`, or next to the input in a directory named after it with a `.sim` extension, so `board.kicad_sch` writes to `board.sim/`.
Each analysis gets a CSV with every vector and, past one point, a PNG of the node voltages or the `--plot` vectors.
AC plots and CSVs give magnitudes in dB, and AC measurements need `vdb(node)` for the same.
An `.op` analysis also fills `operatingPoint` with every node voltage and source current.

ngspice lowercases names. KiCad's export names a labelled net `/name` and an unlabelled one like `Net-_R1-Pad2_`, so `v(/out)` is the voltage on label `out`.
The `.meas` syntax is in the ngspice manual at https://ngspice.sourceforge.io/docs/ngspice-manual.pdf.
