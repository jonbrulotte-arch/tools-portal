import { describe, expect, it } from "vitest";
import { ordersOf, scrubOrder } from "@/lib/walmart-comms/order-lookup";

const order = {
  purchaseOrderId: "1000000001",
  customerOrderId: "200000000001",
  customerEmailId: "someone@example.com",
  orderDate: 1734000000000,
  shippingInfo: {
    phone: "5555550100",
    estimatedDeliveryDate: 1734500000000,
    estimatedShipDate: 1734200000000,
    methodCode: "Standard",
    postalAddress: { name: "Jane Doe", address1: "1 Main St", city: "Town", state: "NV", postalCode: "89101", country: "USA", addressType: "RESIDENTIAL" },
  },
  orderLines: {
    orderLine: [
      {
        lineNumber: "1",
        item: { productName: "Example product", sku: "SKU-1" },
        orderLineQuantity: { unitOfMeasurement: "EACH", amount: "2" },
        statusDate: 1734300000000,
        orderLineStatuses: { orderLineStatus: [{ status: "Acknowledged", statusQuantity: { amount: "2" }, cancellationReason: "CUSTOMER_REQUESTED_SELLER_TO_CANCEL" }] },
      },
    ],
  },
};

describe("walmart order lookup", () => {
  it("removes the customer's details and keeps the order's", () => {
    const s = scrubOrder(order) as typeof order;
    const text = JSON.stringify(s);
    for (const v of ["someone@example.com", "5555550100", "Jane Doe", "1 Main St", "89101", "Town"]) expect(text).not.toContain(v);
    expect(s.shippingInfo).toEqual({ estimatedDeliveryDate: 1734500000000, estimatedShipDate: 1734200000000, methodCode: "Standard" });
    expect(s.purchaseOrderId).toBe("1000000001");
    expect(s.orderLines.orderLine[0].item).toEqual({ productName: "Example product", sku: "SKU-1" });
    expect(s.orderLines.orderLine[0].orderLineStatuses.orderLineStatus[0]).toMatchObject({ status: "Acknowledged", cancellationReason: "CUSTOMER_REQUESTED_SELLER_TO_CANCEL" });
  });

  it("drops personal keys anywhere, not only in shippingInfo", () => {
    expect(scrubOrder({ a: [{ buyerEmail: "x@y.z", contactPhone: "1", note: "ok" }] })).toEqual({ a: [{ note: "ok" }] });
  });

  it("reads both response shapes", () => {
    expect(ordersOf({ order })).toHaveLength(1);
    expect(ordersOf({ list: { elements: { order: [order, order] } } })).toHaveLength(2);
    expect(ordersOf({ list: { elements: { order } } })).toHaveLength(1);
    expect(ordersOf({ list: { elements: {} } })).toEqual([]);
  });
});
