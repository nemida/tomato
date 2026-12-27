export const orderStatuses = [
  'PENDING_PAYMENT',
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED'
] as const;

export type OrderStatus = (typeof orderStatuses)[number];

export interface OrderItem {
  name: string;
  quantity: number;
  unitPrice: number;
}

export interface Order {
  id: string;
  customerId: string;
  restaurantId: string;
  status: OrderStatus;
  total: number;
  currency: string;
  items: OrderItem[];
  cancellationReason: string | null;
  createdAt: string;
  updatedAt: string;
  surgeMultiplier?: number;
}
