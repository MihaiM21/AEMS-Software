import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import "./App.css";

type ConnectionType = "wired" | "wireless";

type SerialPortEntry = {
  name: string;
};

type EmsMode = "SAFE" | "BALANCE" | "PERFORMANCE" | "HIGH_PERFORMANCE";
type AppPage = "OVERVIEW" | "SETTINGS" | "PRODUCT" | "SYSTEM";

type Telemetry = {
  packPowerKw: number;
  packVoltage: number;
  packCurrent: number;
  packSoc: number;
  packTempC: number;
  controllerTempC: number;
  cellMinV: number;
  cellMaxV: number;
  batterySoc: number;
};

const defaultTelemetry: Telemetry = {
  packPowerKw: 8.4,
  packVoltage: 22.8,
  packCurrent: 36.5,
  packSoc: 72,
  packTempC: 34,
  controllerTempC: 38,
  cellMinV: 3.76,
  cellMaxV: 3.81,
  batterySoc: 72,
};

function parseNumber(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return fallback;
}

function parseTelemetryLine(line: string): Telemetry {
  if (!line.trim()) {
    return defaultTelemetry;
  }

  try {
    const parsed = JSON.parse(line) as Record<string, unknown>;
    return {
      packPowerKw: parseNumber(
        parsed.packPowerKw ?? parsed.powerKw,
        defaultTelemetry.packPowerKw,
      ),
      packVoltage: parseNumber(
        parsed.packVoltage ?? parsed.voltage,
        defaultTelemetry.packVoltage,
      ),
      packCurrent: parseNumber(
        parsed.packCurrent ?? parsed.current,
        defaultTelemetry.packCurrent,
      ),
      packSoc: parseNumber(parsed.packSoc ?? parsed.batterySoc, defaultTelemetry.packSoc),
      packTempC: parseNumber(parsed.packTempC ?? parsed.tempC, defaultTelemetry.packTempC),
      controllerTempC: parseNumber(
        parsed.controllerTempC ?? parsed.mosfetTempC,
        defaultTelemetry.controllerTempC,
      ),
      cellMinV: parseNumber(parsed.cellMinV, defaultTelemetry.cellMinV),
      cellMaxV: parseNumber(parsed.cellMaxV, defaultTelemetry.cellMaxV),
      batterySoc: parseNumber(parsed.batterySoc ?? parsed.packSoc, defaultTelemetry.batterySoc),
    };
  } catch {
    // Fallback for CSV or key=value serial formats.
  }

  const keyValues = Object.fromEntries(
    line
      .split(/[;,]/)
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const [key, value] = entry.split(/[=:]/);
        return [key?.trim(), value?.trim()];
      })
      .filter(([key]) => key),
  ) as Record<string, string>;

  if (Object.keys(keyValues).length > 0) {
    return {
      packPowerKw: parseNumber(
        keyValues.packPowerKw ?? keyValues.powerKw ?? keyValues.p,
        defaultTelemetry.packPowerKw,
      ),
      packVoltage: parseNumber(
        keyValues.packVoltage ?? keyValues.voltage ?? keyValues.v,
        defaultTelemetry.packVoltage,
      ),
      packCurrent: parseNumber(
        keyValues.packCurrent ?? keyValues.current ?? keyValues.i,
        defaultTelemetry.packCurrent,
      ),
      packSoc: parseNumber(keyValues.packSoc ?? keyValues.soc, defaultTelemetry.packSoc),
      packTempC: parseNumber(
        keyValues.packTempC ?? keyValues.temp ?? keyValues.tempC,
        defaultTelemetry.packTempC,
      ),
      controllerTempC: parseNumber(
        keyValues.controllerTempC ?? keyValues.mosfetTempC,
        defaultTelemetry.controllerTempC,
      ),
      cellMinV: parseNumber(keyValues.cellMinV, defaultTelemetry.cellMinV),
      cellMaxV: parseNumber(keyValues.cellMaxV, defaultTelemetry.cellMaxV),
      batterySoc: parseNumber(keyValues.batterySoc ?? keyValues.packSoc ?? keyValues.soc, defaultTelemetry.batterySoc),
    };
  }

  const csv = line
    .split(",")
    .map((entry) => Number(entry.trim()))
    .filter((entry) => Number.isFinite(entry));

  if (csv.length >= 8) {
    return {
      packVoltage: csv[0],
      packCurrent: csv[1],
      packPowerKw: csv[2],
      packSoc: csv[3],
      packTempC: csv[4],
      controllerTempC: csv[5],
      cellMinV: csv[6],
      cellMaxV: csv[7],
      batterySoc: csv[3],
    };
  }

  return defaultTelemetry;
}

function buildSparklinePoints(values: number[], width: number, height: number): string {
  if (!values.length) {
    return "";
  }

  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(0.001, max - min);

  return values
    .map((value, index) => {
      const x = (index / Math.max(1, values.length - 1)) * width;
      const y = height - ((value - min) / span) * height;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
}

function formatMode(mode: EmsMode): string {
  if (mode === "HIGH_PERFORMANCE") {
    return "HIGH PERFORMANCE";
  }
  return mode;
}

function formatPage(page: AppPage): string {
  return page;
}

function App() {
  const [connectionType, setConnectionType] = useState<ConnectionType | null>(null);
  const [isTestMode, setIsTestMode] = useState(false);
  const [ports, setPorts] = useState<SerialPortEntry[]>([]);
  const [selectedPort, setSelectedPort] = useState("");
  const [baudRate, setBaudRate] = useState("115200");
  const [isConnected, setIsConnected] = useState(false);
  const [serialOutput, setSerialOutput] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [activeMode, setActiveMode] = useState<EmsMode>("SAFE");
  const [activePage, setActivePage] = useState<AppPage>("OVERVIEW");
  const [packCapacityAh, setPackCapacityAh] = useState(8);
  const [nominalPackVoltage, setNominalPackVoltage] = useState(22.2);
  const [maxPackPowerKw, setMaxPackPowerKw] = useState(20);
  const [pollIntervalMs, setPollIntervalMs] = useState(250);
  const [telemetryRate, setTelemetryRate] = useState("Fast");
  const [autoBalance, setAutoBalance] = useState(true);

  const wiredSelected = connectionType === "wired";
  const dashboardVisible = isConnected || isTestMode;

  const canConnect = useMemo(
    () => wiredSelected && selectedPort.length > 0 && !isConnected,
    [wiredSelected, selectedPort, isConnected],
  );

  const telemetry = useMemo(() => {
    const lines = serialOutput
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    return parseTelemetryLine(lines[lines.length - 1] ?? "");
  }, [serialOutput]);

  const SERIES_CELLS = 6;

  const batteryPercent = Math.min(100, Math.max(0, telemetry.packSoc));
  const avgCellVoltage = telemetry.packVoltage / SERIES_CELLS;
  const cellDeltaMv = Math.max(0, (telemetry.cellMaxV - telemetry.cellMinV) * 1000);
  const cRate = telemetry.packCurrent / Math.max(0.1, packCapacityAh);
  const thermalPercent = Math.min(100, Math.max(0, (telemetry.packTempC / 80) * 100));

  const cellVoltages = Array.from({ length: SERIES_CELLS }, (_, index) => {
    const bias = (index - 2.5) * 0.004;
    const spread = (telemetry.cellMaxV - telemetry.cellMinV) * (index / 5);
    return Number((avgCellVoltage + bias + spread).toFixed(3));
  });

  const recentTelemetry = useMemo(() => {
    const lines = serialOutput
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    const parsed = lines.map((line) => parseTelemetryLine(line));
    if (!parsed.length) {
      return Array.from({ length: 40 }, (_, index) => ({
        ...defaultTelemetry,
        packPowerKw: defaultTelemetry.packPowerKw + Math.sin(index / 6) * 0.9,
        packCurrent: defaultTelemetry.packCurrent + Math.cos(index / 8) * 2.5,
        packTempC: defaultTelemetry.packTempC + Math.sin(index / 9) * 1.8,
      }));
    }
    return parsed.slice(-80);
  }, [serialOutput]);

  const powerSeries = recentTelemetry.map((item) => item.packPowerKw);
  const currentSeries = recentTelemetry.map((item) => item.packCurrent);
  const tempSeries = recentTelemetry.map((item) => item.packTempC);
  const socSeries = recentTelemetry.map((item) => item.packSoc);

  const powerLine = buildSparklinePoints(powerSeries, 760, 180);
  const currentLine = buildSparklinePoints(currentSeries, 760, 180);
  const tempLine = buildSparklinePoints(tempSeries, 760, 120);
  const socLine = buildSparklinePoints(socSeries, 360, 90);

  const NOMINAL_ENERGY_WH = nominalPackVoltage * packCapacityAh;
  const remainingWh = (batteryPercent / 100) * NOMINAL_ENERGY_WH;
  const runtimeMin = telemetry.packCurrent > 0.3
    ? (remainingWh / Math.max(1, telemetry.packVoltage * telemetry.packCurrent)) * 60
    : 999;

  const modePowerTarget = {
    SAFE: maxPackPowerKw * 0.3,
    BALANCE: maxPackPowerKw * 0.45,
    PERFORMANCE: maxPackPowerKw * 0.7,
    HIGH_PERFORMANCE: maxPackPowerKw,
  } as const;

  const modeProfiles: Record<EmsMode, { description: string; maxC: number; maxTempC: number; maxDeltaMv: number; targetPowerKw: number; focus: string; }> = {
    SAFE: {
      description: "Thermal and cell-protection priority with conservative discharge limits.",
      maxC: 2.5,
      maxTempC: 45,
      maxDeltaMv: 20,
      targetPowerKw: modePowerTarget.SAFE,
      focus: "Pack health and fault prevention",
    },
    BALANCE: {
      description: "Cell equalization priority to reduce delta while maintaining steady output.",
      maxC: 3.5,
      maxTempC: 50,
      maxDeltaMv: 15,
      targetPowerKw: modePowerTarget.BALANCE,
      focus: "Cell matching and SOC alignment",
    },
    PERFORMANCE: {
      description: "High dynamic response for motors or bursts without entering extreme stress.",
      maxC: 6,
      maxTempC: 60,
      maxDeltaMv: 35,
      targetPowerKw: modePowerTarget.PERFORMANCE,
      focus: "Fast delivery with monitored stress",
    },
    HIGH_PERFORMANCE: {
      description: "Maximum available output for racing or peak-load scenarios.",
      maxC: 10,
      maxTempC: 70,
      maxDeltaMv: 50,
      targetPowerKw: modePowerTarget.HIGH_PERFORMANCE,
      focus: "Peak power and transient capability",
    },
  };

  const modeProfile = modeProfiles[activeMode];
  const safetyFlags = [
    {
      label: "Cell Delta",
      value: `${cellDeltaMv.toFixed(0)} mV`,
      ok: cellDeltaMv <= modeProfile.maxDeltaMv,
      limit: `<= ${modeProfile.maxDeltaMv} mV`,
    },
    {
      label: "Pack Temperature",
      value: `${telemetry.packTempC.toFixed(1)} C`,
      ok: telemetry.packTempC <= modeProfile.maxTempC,
      limit: `<= ${modeProfile.maxTempC} C`,
    },
    {
      label: "Controller Temperature",
      value: `${telemetry.controllerTempC.toFixed(1)} C`,
      ok: telemetry.controllerTempC <= modeProfile.maxTempC + 8,
      limit: `<= ${modeProfile.maxTempC + 8} C`,
    },
    {
      label: "Discharge C-Rate",
      value: `${cRate.toFixed(2)} C`,
      ok: cRate <= modeProfile.maxC,
      limit: `<= ${modeProfile.maxC.toFixed(1)} C`,
    },
    {
      label: "Power Target",
      value: `${telemetry.packPowerKw.toFixed(2)} kW`,
      ok: telemetry.packPowerKw <= modeProfile.targetPowerKw,
      limit: `<= ${modeProfile.targetPowerKw.toFixed(1)} kW`,
    },
  ];

  const modeInsightRows = {
    SAFE: [
      { label: "Temp Margin", value: `${Math.max(0, modeProfile.maxTempC - telemetry.packTempC).toFixed(1)} C` },
      { label: "Stress Index", value: `${Math.min(100, (cRate / modeProfile.maxC) * 100).toFixed(0)}%` },
      { label: "Protection State", value: safetyFlags.every((flag) => flag.ok) ? "Nominal" : "Derating" },
    ],
    BALANCE: [
      { label: "Cell Delta", value: `${cellDeltaMv.toFixed(0)} mV` },
      { label: "Balance Urgency", value: `${Math.min(100, (cellDeltaMv / 60) * 100).toFixed(0)}%` },
      { label: "SOC Drift", value: `${Math.max(0, 100 - batteryPercent).toFixed(0)}% to full` },
    ],
    PERFORMANCE: [
      { label: "Power Headroom", value: `${Math.max(0, modeProfile.targetPowerKw - telemetry.packPowerKw).toFixed(2)} kW` },
      { label: "Dynamic C-Load", value: `${cRate.toFixed(2)} C` },
      { label: "Thermal Load", value: `${thermalPercent.toFixed(0)}%` },
    ],
    HIGH_PERFORMANCE: [
      { label: "Peak Utilization", value: `${Math.min(100, (telemetry.packPowerKw / Math.max(0.1, maxPackPowerKw)) * 100).toFixed(0)}%` },
      { label: "Burst Capability", value: `${Math.max(0, 100 - (cRate / 12) * 100).toFixed(0)}%` },
      { label: "Thermal Reserve", value: `${Math.max(0, 85 - telemetry.packTempC).toFixed(1)} C` },
    ],
  }[activeMode];

  const pageTabs: AppPage[] = ["OVERVIEW", "SETTINGS", "PRODUCT", "SYSTEM"];

  const loadPorts = async () => {
    try {
      const availablePorts = await invoke<SerialPortEntry[]>("list_serial_ports");
      setPorts(availablePorts);
      if (!availablePorts.find((port) => port.name === selectedPort)) {
        setSelectedPort(availablePorts[0]?.name ?? "");
      }
      setStatusMessage(availablePorts.length ? "COM ports loaded" : "No COM ports found");
    } catch (error) {
      setStatusMessage(`Failed to load COM ports: ${String(error)}`);
    }
  };

  const connectToPort = async () => {
    try {
      await invoke("connect_serial_port", {
        portName: selectedPort,
        baudRate: Number(baudRate) || 115200,
      });
      setIsConnected(true);
      setStatusMessage(`Connected to ${selectedPort}`);
    } catch (error) {
      setStatusMessage(`Connection failed: ${String(error)}`);
    }
  };

  const disconnectPort = async () => {
    if (isTestMode) {
      setIsTestMode(false);
      setStatusMessage("Test mode ended");
      return;
    }

    try {
      await invoke("disconnect_serial_port");
      setIsConnected(false);
      setStatusMessage("Disconnected");
    } catch (error) {
      setStatusMessage(`Disconnect failed: ${String(error)}`);
    }
  };

  useEffect(() => {
    if (wiredSelected) {
      loadPorts();
    }
  }, [wiredSelected]);

  useEffect(() => {
    if (!isConnected) {
      return;
    }

    const poll = window.setInterval(async () => {
      try {
        const chunk = await invoke<string>("read_serial_data");
        if (chunk) {
          setSerialOutput((prev) => `${prev}${chunk}`.slice(-16000));
        }
      } catch (error) {
        setStatusMessage(`Read error: ${String(error)}`);
      }
    }, pollIntervalMs);

    return () => window.clearInterval(poll);
  }, [isConnected, pollIntervalMs]);

  return (
    <main className="w-full h-screen bg-[radial-gradient(circle_at_top_left,#090a0d_0%,#111318_45%,#090a0d_100%)] text-white overflow-auto">
      {!dashboardVisible && (
        <div className="min-h-screen flex items-center justify-center p-6">
          <div className="flex flex-col items-center gap-12 animate-fadeIn">
            <header className="flex flex-col items-center text-center">
              <img
                src="/Logo AEMS.png"
                className="w-[100px] h-auto mb-8 drop-shadow-[0_0_20px_rgba(255,255,255,0.1)]"
                alt="AEMS logo"
              />
              <h1 className="text-[2.5rem] font-semibold m-0 tracking-tight text-[#eeeeee]">
                Advanced Energy Management System
              </h1>
              <p className="text-base text-[#8e98ab] mt-2 font-normal">
                select your connection type to continue
              </p>
            </header>

            <div className="flex flex-row gap-4 items-center flex-wrap justify-center">
              <button
                type="button"
                onClick={() => setConnectionType("wired")}
                className={`w-[240px] px-6 py-3 bg-transparent border rounded-lg text-[0.95rem] font-medium cursor-pointer transition-all duration-200 hover:bg-white/5 hover:-translate-y-0.5 hover:shadow-[0_4px_12px_rgba(0,0,0,0.5)] active:translate-y-0 ${
                  wiredSelected ? "border-lime-300/60 text-lime-100" : "border-white/10 text-white"
                }`}
              >
                Wired connection
              </button>
              <button
                type="button"
                onClick={() => setConnectionType("wireless")}
                className={`w-[240px] px-6 py-3 bg-transparent border rounded-lg text-[0.95rem] font-medium cursor-pointer transition-all duration-200 hover:text-white hover:border-white/20 hover:bg-white/5 hover:-translate-y-0.5 hover:shadow-[0_4px_12px_rgba(0,0,0,0.5)] active:translate-y-0 ${
                  connectionType === "wireless"
                    ? "border-lime-300/60 text-lime-100"
                    : "border-white/5 text-gray-400"
                }`}
              >
                Wireless connection
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsTestMode(true);
                  setStatusMessage("Test mode active");
                }}
                className="w-[240px] px-6 py-3 bg-lime-300/10 border border-lime-300/40 rounded-lg text-[0.95rem] font-medium cursor-pointer transition-all duration-200 hover:bg-lime-300/20 hover:-translate-y-0.5 hover:shadow-[0_4px_12px_rgba(0,0,0,0.5)] active:translate-y-0 text-lime-100"
              >
                Test Mode
              </button>
            </div>

            {wiredSelected && (
              <section className="w-full max-w-[620px] p-4 rounded-2xl border border-lime-300/20 bg-[#0d121d]/80 backdrop-blur-md flex flex-col gap-3 shadow-[0_15px_40px_rgba(3,10,18,0.45)]">
                <div className="flex flex-row gap-2 items-center flex-wrap">
                  <select
                    value={selectedPort}
                    onChange={(event) => setSelectedPort(event.target.value)}
                    className="flex-1 min-w-[200px] px-3 py-2 rounded-lg bg-black/30 border border-white/15 text-white"
                  >
                    {!ports.length && <option value="">No COM ports detected</option>}
                    {ports.map((port) => (
                      <option key={port.name} value={port.name}>
                        {port.name}
                      </option>
                    ))}
                  </select>

                  <input
                    type="number"
                    value={baudRate}
                    onChange={(event) => setBaudRate(event.target.value)}
                    className="w-[130px] px-3 py-2 rounded-lg bg-black/30 border border-white/15 text-white"
                    placeholder="Baud"
                  />

                  <button
                    type="button"
                    onClick={loadPorts}
                    className="px-3 py-2 rounded-lg border border-white/20 text-white hover:bg-white/10"
                  >
                    Refresh
                  </button>
                </div>

                <div className="flex flex-row gap-2">
                  <button
                    type="button"
                    onClick={connectToPort}
                    disabled={!canConnect}
                    className="px-4 py-2 rounded-lg border border-emerald-500/40 text-emerald-300 disabled:opacity-50 hover:bg-emerald-500/10"
                  >
                    Connect and Open Dashboard
                  </button>
                </div>

                <p className="text-sm text-gray-300 m-0">{statusMessage}</p>
              </section>
            )}
          </div>
        </div>
      )}

      {dashboardVisible && (
        <section className="min-h-screen p-5 md:p-10 animate-fadeIn relative overflow-hidden">
          <div className="pointer-events-none absolute -top-28 -left-24 w-[320px] h-[320px] rounded-full bg-lime-500/10 blur-[90px]" />
          <div className="pointer-events-none absolute bottom-6 right-8 w-[280px] h-[280px] rounded-full bg-sky-400/8 blur-[90px]" />

          <div className="relative max-w-[1360px] mx-auto flex flex-col gap-5">
            <header className="rounded-[28px] border border-lime-300/20 bg-[linear-gradient(140deg,rgba(16,24,38,0.95)_0%,rgba(12,16,24,0.9)_55%,rgba(10,12,18,0.92)_100%)] backdrop-blur-xl shadow-[0_20px_50px_rgba(0,0,0,0.35)] p-5 md:p-7 flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4">
              <div>
                <p className="text-[11px] uppercase tracking-[0.22em] text-lime-200/75 m-0">Operations Center</p>
                <h2 className="text-2xl md:text-[2.15rem] font-semibold m-0 mt-1 text-[#eef6ff]">6S High-Performance Pack Dashboard</h2>
                <p className="text-sm text-slate-300 m-0 mt-2">Live stream: {isTestMode ? "TEST MODE" : selectedPort} at {baudRate} baud</p>
                <p className="text-xs text-slate-500 m-0 mt-1">Active mode: {formatMode(activeMode)}</p>
              </div>

              <div className="flex items-center gap-3 flex-wrap">
                <span className="inline-flex items-center px-3 py-1 rounded-full border border-emerald-300/35 bg-emerald-400/10 text-emerald-200 text-sm">
                  {isTestMode ? "Test Mode" : "Online"} · {formatMode(activeMode)}
                </span>
                <span className="inline-flex items-center px-3 py-1 rounded-full border border-lime-200/20 text-slate-200 text-sm bg-lime-300/[0.04]">
                  Runtime Est. {Math.min(runtimeMin, 999).toFixed(0)} min
                </span>
                <button
                  type="button"
                  onClick={disconnectPort}
                  className="px-4 py-2 rounded-xl border border-white/20 text-slate-200 hover:bg-white/10"
                >
                  {isTestMode ? "Exit Test Mode" : "Disconnect"}
                </button>
              </div>
            </header>

            <section className="grid grid-cols-1 lg:grid-cols-[260px_1fr] gap-4 items-start">
              <aside className="sticky top-6 rounded-2xl border border-lime-200/15 bg-[#0e1420]/90 backdrop-blur-md p-3 shadow-[0_14px_32px_rgba(0,0,0,0.28)]">
                <p className="m-0 px-2 text-[11px] uppercase tracking-[0.2em] text-slate-500">Navigation</p>
                <div className="mt-2 space-y-2">
                  {pageTabs.map((tab) => {
                    const active = tab === activePage;
                    return (
                      <button
                        key={tab}
                        type="button"
                        onClick={() => setActivePage(tab)}
                        className={`w-full text-left px-3 py-2.5 rounded-xl border text-sm tracking-wide transition-colors ${
                          active
                            ? "border-lime-100/90 bg-gradient-to-r from-lime-100 to-slate-100 text-slate-900"
                            : "border-white/10 text-slate-300 hover:bg-white/8"
                        }`}
                      >
                        {formatPage(tab)}
                      </button>
                    );
                  })}
                </div>

                <p className="m-0 mt-4 px-2 text-[11px] uppercase tracking-[0.2em] text-slate-500">EMS Modes</p>
                <div className="mt-2 space-y-2">
                  {(["SAFE", "BALANCE", "PERFORMANCE", "HIGH_PERFORMANCE"] as EmsMode[]).map((mode) => {
                    const isActive = mode === activeMode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setActiveMode(mode)}
                        className={`w-full text-left rounded-xl px-3 py-2.5 border transition-colors ${
                          isActive
                            ? "border-lime-100/90 bg-gradient-to-r from-lime-100 to-slate-100 text-slate-900"
                            : "border-white/10 bg-transparent text-slate-300 hover:bg-white/8"
                        }`}
                      >
                        <p className="m-0 text-xs uppercase tracking-wide">{formatMode(mode)}</p>
                      </button>
                    );
                  })}
                </div>

                <div className="mt-3 p-3 rounded-xl border border-lime-200/10 bg-lime-200/[0.03] text-xs text-slate-400">
                  <p className="m-0 text-lime-100">{formatMode(activeMode)} focus</p>
                  <p className="m-0 mt-1">{modeProfile.focus}</p>
                  <p className="m-0 mt-2 text-slate-500">{modeProfile.description}</p>
                </div>
              </aside>

              <div className="space-y-4">
            {activePage === "OVERVIEW" && (
              <>
                <section className="rounded-2xl border border-lime-200/15 bg-[#0f1624]/92 backdrop-blur-md p-4 md:p-5 shadow-[0_14px_32px_rgba(0,0,0,0.28)]">
                  <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-x-4 gap-y-3 text-sm">
                    <div>
                      <p className="m-0 text-[11px] uppercase tracking-wide text-slate-500">Pack Power</p>
                      <p className="m-0 mt-1 text-2xl font-semibold text-slate-100">{telemetry.packPowerKw.toFixed(2)}<span className="text-sm text-slate-400"> kW</span></p>
                    </div>
                    <div>
                      <p className="m-0 text-[11px] uppercase tracking-wide text-slate-500">Pack Voltage</p>
                      <p className="m-0 mt-1 text-2xl font-semibold text-slate-100">{telemetry.packVoltage.toFixed(2)}<span className="text-sm text-slate-400"> V</span></p>
                    </div>
                    <div>
                      <p className="m-0 text-[11px] uppercase tracking-wide text-slate-500">Current</p>
                      <p className="m-0 mt-1 text-2xl font-semibold text-slate-100">{telemetry.packCurrent.toFixed(1)}<span className="text-sm text-slate-400"> A</span></p>
                    </div>
                    <div>
                      <p className="m-0 text-[11px] uppercase tracking-wide text-slate-500">SOC</p>
                      <p className="m-0 mt-1 text-2xl font-semibold text-slate-100">{batteryPercent.toFixed(0)}<span className="text-sm text-slate-400">%</span></p>
                    </div>
                    <div>
                      <p className="m-0 text-[11px] uppercase tracking-wide text-slate-500">Energy Remaining</p>
                      <p className="m-0 mt-1 text-2xl font-semibold text-slate-100">{remainingWh.toFixed(0)}<span className="text-sm text-slate-400"> Wh</span></p>
                    </div>
                    <div>
                      <p className="m-0 text-[11px] uppercase tracking-wide text-slate-500">Cell Delta</p>
                      <p className="m-0 mt-1 text-2xl font-semibold text-slate-100">{cellDeltaMv.toFixed(0)}<span className="text-sm text-slate-400"> mV</span></p>
                    </div>
                    <div>
                      <p className="m-0 text-[11px] uppercase tracking-wide text-slate-500">C-Rate</p>
                      <p className="m-0 mt-1 text-2xl font-semibold text-slate-100">{cRate.toFixed(2)}<span className="text-sm text-slate-400"> C</span></p>
                    </div>
                    <div>
                      <p className="m-0 text-[11px] uppercase tracking-wide text-slate-500">Thermal Margin</p>
                      <p className="m-0 mt-1 text-2xl font-semibold text-slate-100">{Math.max(0, 100 - thermalPercent).toFixed(0)}<span className="text-sm text-slate-400">%</span></p>
                    </div>
                  </div>

                  <div className="mt-4 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-lime-100 via-sky-200 to-blue-300"
                      style={{ width: `${Math.min(100, (telemetry.packPowerKw / modeProfile.targetPowerKw) * 100)}%` }}
                    />
                  </div>

                  <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-2 text-xs text-slate-400">
                    {modeInsightRows.map((row, index) => (
                      <div key={row.label} className={`border border-white/10 rounded-lg px-3 py-2 ${index === 1 ? "bg-lime-300/[0.06]" : "bg-black/15"}`}>
                        <p className="m-0 text-slate-500 uppercase tracking-wide">{row.label}</p>
                        <p className="m-0 mt-1 text-slate-200">{row.value}</p>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="grid grid-cols-1 xl:grid-cols-[2.1fr_1fr] gap-4">
                  <div className="rounded-2xl border border-lime-200/15 bg-[#0f1624]/92 p-4 md:p-5 shadow-[0_14px_32px_rgba(0,0,0,0.28)]">
                    <div className="flex items-end justify-between gap-4">
                      <div>
                        <h3 className="m-0 text-lg font-semibold text-slate-100">High-Power Timeline</h3>
                        <p className="m-0 mt-1 text-sm text-slate-400">Power and current trend from live serial telemetry</p>
                      </div>
                    </div>

                    <svg viewBox="0 0 760 180" className="mt-4 w-full h-[220px] rounded-xl bg-black/25 border border-white/10">
                      <polyline points={powerLine} fill="none" stroke="#b9e7ff" strokeWidth="2.4" strokeLinecap="round" />
                      <polyline points={currentLine} fill="none" stroke="#b5bfd1" strokeWidth="1.8" strokeDasharray="5 4" strokeLinecap="round" />
                    </svg>

                    <div className="mt-3 flex items-center gap-5 text-xs text-slate-400">
                      <span className="inline-flex items-center gap-2"><span className="w-5 h-[2px] bg-lime-200" /> Pack Power (kW)</span>
                      <span className="inline-flex items-center gap-2"><span className="w-5 h-[2px] bg-slate-400" /> Pack Current (A)</span>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-lime-200/15 bg-[#0f1624]/92 p-4 md:p-5 shadow-[0_14px_32px_rgba(0,0,0,0.28)]">
                    <h3 className="m-0 text-lg font-semibold text-slate-100">SOC and Thermal</h3>
                    <p className="m-0 mt-1 text-sm text-slate-400">Charge trajectory and thermal exposure</p>

                    <svg viewBox="0 0 360 90" className="mt-4 w-full h-[110px] rounded-xl bg-black/25 border border-white/10">
                      <polyline points={socLine} fill="none" stroke="#d9f4ff" strokeWidth="2.2" strokeLinecap="round" />
                    </svg>

                    <svg viewBox="0 0 360 120" className="mt-3 w-full h-[130px] rounded-xl bg-black/25 border border-white/10">
                      <polyline points={tempLine} fill="none" stroke="#c8d2e0" strokeWidth="2" strokeLinecap="round" />
                    </svg>

                    <div className="mt-4 text-sm text-slate-400">
                      <p className="m-0">Pack {telemetry.packTempC.toFixed(1)} C</p>
                      <p className="m-0 mt-1">Controller {telemetry.controllerTempC.toFixed(1)} C</p>
                    </div>
                  </div>
                </section>

                <section className="grid grid-cols-1 lg:grid-cols-[1.7fr_1fr] gap-4">
                  <div className="rounded-2xl border border-lime-200/15 bg-[#0f1624]/92 p-4 md:p-5 shadow-[0_14px_32px_rgba(0,0,0,0.28)]">
                    <h3 className="m-0 text-lg font-semibold text-slate-100">6S Cell Voltage Matrix</h3>
                    <p className="m-0 mt-1 text-sm text-slate-400">Per-cell voltage bars tuned for performance pack balancing</p>

                    <div className="mt-4 space-y-3">
                      {cellVoltages.map((cellVoltage, index) => {
                        const normalized = Math.min(100, Math.max(0, ((cellVoltage - 3.0) / 1.2) * 100));
                        return (
                          <div key={`cell-row-${index + 1}`}>
                            <div className="flex items-center justify-between text-sm">
                              <span className="text-slate-300">Cell {index + 1}</span>
                              <span className="text-slate-400">{cellVoltage.toFixed(3)} V</span>
                            </div>
                            <div className="mt-1 h-2 rounded-full bg-slate-800 overflow-hidden">
                              <div className="h-full bg-gradient-to-r from-lime-100 to-sky-200" style={{ width: `${normalized}%` }} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-lime-200/15 bg-[#0f1624]/92 p-4 md:p-5 shadow-[0_14px_32px_rgba(0,0,0,0.28)]">
                    <h3 className="m-0 text-lg font-semibold text-slate-100">Safety Flags</h3>
                    <div className="mt-4 divide-y divide-white/10 border border-white/10 rounded-xl overflow-hidden bg-black/20">
                      {safetyFlags.map((flag) => (
                        <div key={flag.label} className="px-3 py-2 flex items-center justify-between text-sm">
                          <span className="text-slate-300">{flag.label}</span>
                          <div className="text-right">
                            <p className={`m-0 ${flag.ok ? "text-emerald-300" : "text-amber-300"}`}>{flag.value}</p>
                            <p className="m-0 text-xs text-slate-500">Limit {flag.limit}</p>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="mt-4 text-sm text-slate-400 space-y-1">
                      <p className="m-0">Pack nominal: {nominalPackVoltage.toFixed(1)} V</p>
                      <p className="m-0">Pack capacity: {packCapacityAh.toFixed(1)} Ah</p>
                      <p className="m-0">Serial link: {selectedPort} @ {baudRate}</p>
                    </div>
                  </div>
                </section>
              </>
            )}

            {activePage === "SETTINGS" && (
              <section className="grid grid-cols-1 xl:grid-cols-[1.3fr_1fr] gap-4">
                <div className="rounded-2xl border border-lime-200/15 bg-[#0f1624]/92 p-5 md:p-6 shadow-[0_14px_32px_rgba(0,0,0,0.28)]">
                  <h3 className="m-0 text-xl font-semibold text-slate-100">Configuration</h3>
                  <p className="m-0 mt-1 text-sm text-slate-400">Tune pack profile, telemetry cadence, and automated behavior.</p>

                  <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                    <label className="flex flex-col gap-1">
                      <span className="text-slate-400">Pack Capacity (Ah)</span>
                      <input
                        type="number"
                        min={1}
                        step="0.1"
                        value={packCapacityAh}
                        onChange={(event) => setPackCapacityAh(Math.max(1, Number(event.target.value) || 1))}
                        className="px-3 py-2 rounded-xl bg-black/35 border border-white/15 text-white"
                      />
                    </label>

                    <label className="flex flex-col gap-1">
                      <span className="text-slate-400">Nominal Pack Voltage (V)</span>
                      <input
                        type="number"
                        min={10}
                        step="0.1"
                        value={nominalPackVoltage}
                        onChange={(event) => setNominalPackVoltage(Math.max(10, Number(event.target.value) || 10))}
                        className="px-3 py-2 rounded-xl bg-black/35 border border-white/15 text-white"
                      />
                    </label>

                    <label className="flex flex-col gap-1">
                      <span className="text-slate-400">Max Pack Power (kW)</span>
                      <input
                        type="number"
                        min={1}
                        step="0.1"
                        value={maxPackPowerKw}
                        onChange={(event) => setMaxPackPowerKw(Math.max(1, Number(event.target.value) || 1))}
                        className="px-3 py-2 rounded-xl bg-black/35 border border-white/15 text-white"
                      />
                    </label>

                    <label className="flex flex-col gap-1">
                      <span className="text-slate-400">Telemetry Profile</span>
                      <select
                        value={telemetryRate}
                        onChange={(event) => {
                          const rate = event.target.value;
                          setTelemetryRate(rate);
                          setPollIntervalMs(rate === "Fast" ? 200 : rate === "Balanced" ? 400 : 800);
                        }}
                        className="px-3 py-2 rounded-xl bg-black/35 border border-white/15 text-white"
                      >
                        <option value="Fast">Fast (200 ms)</option>
                        <option value="Balanced">Balanced (400 ms)</option>
                        <option value="Economy">Economy (800 ms)</option>
                      </select>
                    </label>
                  </div>

                  <label className="mt-4 inline-flex items-center gap-2 text-sm text-slate-300">
                    <input
                      type="checkbox"
                      checked={autoBalance}
                      onChange={(event) => setAutoBalance(event.target.checked)}
                      className="accent-lime-300"
                    />
                    Auto balance when delta exceeds target
                  </label>
                </div>

                <div className="rounded-2xl border border-lime-200/15 bg-[#0f1624]/92 p-5 md:p-6 shadow-[0_14px_32px_rgba(0,0,0,0.28)]">
                  <h3 className="m-0 text-xl font-semibold text-slate-100">Settings Preview</h3>
                  <div className="mt-4 space-y-3 text-sm text-slate-300">
                    <p className="m-0">Nominal Energy: {NOMINAL_ENERGY_WH.toFixed(1)} Wh</p>
                    <p className="m-0">Telemetry Interval: {pollIntervalMs} ms</p>
                    <p className="m-0">Auto Balance: {autoBalance ? "Enabled" : "Disabled"}</p>
                    <p className="m-0">Target Power ({formatMode(activeMode)}): {modeProfile.targetPowerKw.toFixed(1)} kW</p>
                  </div>

                  <div className="mt-4 border border-white/10 rounded-xl overflow-hidden text-xs">
                    {(["SAFE", "BALANCE", "PERFORMANCE", "HIGH_PERFORMANCE"] as EmsMode[]).map((mode) => (
                      <div key={mode} className="px-3 py-2 flex items-center justify-between border-b border-white/10 last:border-b-0 text-slate-400">
                        <span>{formatMode(mode)}</span>
                        <span>{modeProfiles[mode].targetPowerKw.toFixed(1)} kW</span>
                      </div>
                    ))}
                  </div>
                </div>
              </section>
            )}

            {activePage === "PRODUCT" && (
              <section className="grid grid-cols-1 xl:grid-cols-[1.4fr_1fr] gap-4">
                <div className="rounded-2xl border border-lime-200/15 bg-[#0f1624]/92 p-5 md:p-6 shadow-[0_14px_32px_rgba(0,0,0,0.28)]">
                  <h3 className="m-0 text-xl font-semibold text-slate-100">Product Overview</h3>
                  <p className="m-0 mt-2 text-sm text-slate-400">AEMS 6S platform for high-performance packs, mobility systems, and compact energy modules.</p>

                  <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                    <div className="rounded-xl border border-white/10 bg-black/20 p-3">
                      <p className="m-0 text-slate-500 uppercase text-xs">Architecture</p>
                      <p className="m-0 mt-1 text-slate-200">6S Li-Ion intelligent EMS with adaptive mode engine</p>
                    </div>
                    <div className="rounded-xl border border-white/10 bg-black/20 p-3">
                      <p className="m-0 text-slate-500 uppercase text-xs">Use Cases</p>
                      <p className="m-0 mt-1 text-slate-200">Racing packs, robotics, drones, and high-power UPS modules</p>
                    </div>
                    <div className="rounded-xl border border-white/10 bg-black/20 p-3">
                      <p className="m-0 text-slate-500 uppercase text-xs">Safety Features</p>
                      <p className="m-0 mt-1 text-slate-200">Cell imbalance detection, thermal supervision, mode-based derating</p>
                    </div>
                    <div className="rounded-xl border border-white/10 bg-black/20 p-3">
                      <p className="m-0 text-slate-500 uppercase text-xs">Performance</p>
                      <p className="m-0 mt-1 text-slate-200">Continuous high-current support with peak burst management</p>
                    </div>
                  </div>
                </div>

                <div className="rounded-2xl border border-lime-200/15 bg-[#0f1624]/92 p-5 md:p-6 shadow-[0_14px_32px_rgba(0,0,0,0.28)]">
                  <h3 className="m-0 text-xl font-semibold text-slate-100">Specification Sheet</h3>
                  <div className="mt-4 divide-y divide-white/10 border border-white/10 rounded-xl overflow-hidden text-sm">
                    <div className="px-3 py-2 flex justify-between"><span className="text-slate-400">Series Cells</span><span className="text-slate-200">6S</span></div>
                    <div className="px-3 py-2 flex justify-between"><span className="text-slate-400">Nominal Voltage</span><span className="text-slate-200">{nominalPackVoltage.toFixed(1)} V</span></div>
                    <div className="px-3 py-2 flex justify-between"><span className="text-slate-400">Pack Capacity</span><span className="text-slate-200">{packCapacityAh.toFixed(1)} Ah</span></div>
                    <div className="px-3 py-2 flex justify-between"><span className="text-slate-400">Max Power</span><span className="text-slate-200">{maxPackPowerKw.toFixed(1)} kW</span></div>
                    <div className="px-3 py-2 flex justify-between"><span className="text-slate-400">Telemetry Link</span><span className="text-slate-200">Serial {selectedPort || "-"}</span></div>
                  </div>
                </div>
              </section>
            )}

            {activePage === "SYSTEM" && (
              <section className="grid grid-cols-1 xl:grid-cols-[1.15fr_1fr] gap-4">
                <div className="rounded-2xl border border-lime-200/15 bg-[#0f1624]/92 p-5 md:p-6 shadow-[0_14px_32px_rgba(0,0,0,0.28)]">
                  <h3 className="m-0 text-xl font-semibold text-slate-100">System and Connection Info</h3>
                  <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                    <div className="rounded-xl border border-white/10 bg-black/20 p-3">
                      <p className="m-0 text-slate-500 uppercase text-xs">Connection</p>
                      <p className="m-0 mt-1 text-slate-200">{selectedPort} @ {baudRate}</p>
                    </div>
                    <div className="rounded-xl border border-white/10 bg-black/20 p-3">
                      <p className="m-0 text-slate-500 uppercase text-xs">Polling</p>
                      <p className="m-0 mt-1 text-slate-200">{pollIntervalMs} ms ({telemetryRate})</p>
                    </div>
                    <div className="rounded-xl border border-white/10 bg-black/20 p-3">
                      <p className="m-0 text-slate-500 uppercase text-xs">Frames Buffered</p>
                      <p className="m-0 mt-1 text-slate-200">{recentTelemetry.length}</p>
                    </div>
                    <div className="rounded-xl border border-white/10 bg-black/20 p-3">
                      <p className="m-0 text-slate-500 uppercase text-xs">Status</p>
                      <p className="m-0 mt-1 text-slate-200">{statusMessage || "Live monitoring"}</p>
                    </div>
                  </div>
                </div>

                <article className="rounded-2xl border border-lime-200/15 bg-[#0f1624]/92 p-5 md:p-6 shadow-[0_14px_32px_rgba(0,0,0,0.28)]">
                  <div className="flex items-center justify-between">
                    <h3 className="m-0 text-lg font-semibold text-slate-100">Serial Event Stream</h3>
                    <button
                      type="button"
                      onClick={() => setSerialOutput("")}
                      className="px-3 py-1.5 rounded-lg border border-white/20 text-slate-200 hover:bg-white/10 text-sm"
                    >
                      Clear
                    </button>
                  </div>
                  <textarea
                    value={serialOutput}
                    readOnly
                    className="mt-3 w-full h-[320px] rounded-xl bg-black/35 border border-white/10 text-slate-200 p-3 resize-none font-mono text-sm"
                    placeholder="Waiting for incoming serial frames..."
                  />
                </article>
              </section>
            )}
              </div>
            </section>
          </div>
        </section>
      )}
    </main>
  );
}

export default App;
