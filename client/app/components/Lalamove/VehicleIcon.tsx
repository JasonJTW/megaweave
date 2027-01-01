import { Bike, Car, Truck, type LucideIcon } from "lucide-react";
import type { VehicleType } from "@/utils/lalamove";

const ICONS: Record<VehicleType, LucideIcon> = {
  MOTORCYCLE: Bike,
  SUV: Car,
  VAN: Truck,
  TRUCK175: Truck,
  TRUCK330: Truck,
};

export default function VehicleIcon({ vehicle }: { vehicle: VehicleType }) {
  const Icon = ICONS[vehicle];
  return <Icon className="h-4 w-4" />;
}
