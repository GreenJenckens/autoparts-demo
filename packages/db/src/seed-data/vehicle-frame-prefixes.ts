// Entirely new fictional data for exercising the frame-prefix matching workflow.
export interface VehicleFrameSeed {
  readonly prefix: string;
  readonly make: string;
  readonly model: string;
  readonly generation?: string;
  readonly bodyType?: string;
  readonly yearsFrom?: number;
  readonly yearsTo?: number;
  readonly engine?: string;
  readonly drive?: string;
  readonly transmission?: string;
  readonly fapiModelName?: string;
  readonly fapiGenerationCode?: string;
  readonly confidence?: 'verified' | 'probable';
  readonly sourceUrl?: string;
  readonly notes?: string;
}

export const VEHICLE_FRAME_PREFIXES: readonly VehicleFrameSeed[] = [
  { prefix: "DEMO01", make: "Example Motors", model: "Demo Compact", generation: "1", yearsFrom: 2020, yearsTo: 2024, confidence: "probable", notes: "Fictional example" },
  { prefix: "DEMO02", make: "Example Motors", model: "Demo Wagon", generation: "1", yearsFrom: 2021, yearsTo: 2025, confidence: "probable", notes: "Fictional example" },
  { prefix: "DEMO03", make: "Sample Vehicles", model: "Sample SUV", generation: "1", yearsFrom: 2018, yearsTo: 2023, confidence: "probable", notes: "Fictional example" },
]
