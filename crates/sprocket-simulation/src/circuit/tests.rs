use std::path::Path;

use super::{Args, Verdict, measured_value, run};
use crate::Engines;

#[test]
fn reads_measurements_from_the_ngspice_log() {
    let log = "  Measurements for Transient Analysis\n\
               Error: no such vector as v(nope).\n \
               .meas tran vbad find v(nope) at=1m failed!\n\
               vtau                =  6.321194e-01\n\
               tr                  =  2.197212e-03 targ=  2.302579e-03 trig=  1.053663e-04\n";

    assert_eq!(measured_value(log, "vtau"), Some(0.6321194));
    assert_eq!(measured_value(log, "tr"), Some(2.197212e-3));
    assert_eq!(measured_value(log, "vbad"), None);
    assert_eq!(measured_value(log, "v"), None);
}

/// Runs `netlist` through the installed engines, which `SPROCKET_PCB_SIM_ENGINES` points to.
fn simulate(
    netlist: &str,
    analyses: &[&str],
    measures: &[&str],
    checks: &[&str],
) -> super::Summary {
    let engines = Engines::from_env().unwrap();
    let project = tempfile::tempdir().unwrap();
    let input = project.path().join("circuit under test.cir");
    std::fs::write(&input, netlist).unwrap();
    let args = Args {
        input,
        analyses: analyses.iter().map(|line| line.to_string()).collect(),
        measures: measures.iter().map(|line| line.to_string()).collect(),
        checks: checks.iter().map(|check| check.parse().unwrap()).collect(),
        plots: Vec::new(),
        out: None,
    };
    let summary = run(&args, &engines).unwrap();
    for analysis in &summary.analyses {
        assert!(Path::new(&analysis.data).is_file());
    }
    summary
}

#[test]
#[ignore = "needs the PCB Simulation engines in SPROCKET_PCB_SIM_ENGINES"]
fn divider_operating_point_matches_ohms_law() {
    let summary = simulate(
        "divider\nV1 in 0 3.3\nR1 in out 10k\nR2 out 0 4.7k\n.end\n",
        &[".op"],
        &[],
        &[],
    );

    assert!(summary.verdict == Verdict::Pass, "{:?}", summary.errors);
    let expected = 3.3 * 4.7 / 14.7;
    assert!((summary.operating_point["v(out)"] - expected).abs() < 1e-9);
}

#[test]
#[ignore = "needs the PCB Simulation engines in SPROCKET_PCB_SIM_ENGINES"]
fn rc_step_reaches_63_percent_after_one_time_constant() {
    let netlist = "rc\nV1 in 0 PULSE(0 1 0 1n 1n 1 2) AC 1\nR1 in out 1k\nC1 out 0 1u\n.end\n";
    let summary = simulate(
        netlist,
        &["tran 5u 5m", ".ac dec 10 1 100k"],
        &[
            "tran vtau FIND v(out) AT=1m",
            ".meas ac gain FIND vdb(out) AT=159.15",
        ],
        &["vtau>0.63", "vtau<0.634", "gain<-2.9", "gain>-3.1"],
    );

    assert!(summary.verdict == Verdict::Pass, "{:?}", summary.errors);
    let plots: Vec<_> = summary
        .analyses
        .iter()
        .filter_map(|a| a.plot.as_ref())
        .collect();
    assert_eq!(plots.len(), 2);

    let failing = simulate(
        netlist,
        &[".tran 5u 5m"],
        &["tran vtau FIND v(out) AT=1m"],
        &["vtau>0.7"],
    );
    assert!(failing.verdict == Verdict::Fail);
}
