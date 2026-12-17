import api from "./api";

export const placeOrder = async (order, idempotencyKey) => {
  const config = idempotencyKey
    ? { headers: { "Idempotency-Key": idempotencyKey } }
    : undefined;

  const response = await api.post("/orders", order, config);

  return response.data;
};

export const createPaymentOrder = async (
    products,
    customer,
    idempotencyKey,
    paymentMethod
) => {

    const response = await api.post(
        "/payments/create-order",
        {
            products,
            customer,
            paymentMethod
        },
        {
            headers: {
                "Idempotency-Key": idempotencyKey
            }
        }
    );

    return response.data;
};


export const getOrders = async () => {
    const response = await api.get("/orders");
    return response.data.orders;
};
export const getOredersAdmin=async ()=>{
  const respons=await api.get('/orders/admin')
  return respons.data.orders
}
export const UpdateOrder=async (id,status)=>{
const respons =  await api.patch(`/orders/admin/${id}`,{status:status});
   return {
  status: respons.order
};
}
export const deleteOrder=async (id)=>{
  await api.delete(`/orders/${id}`)
}

export const verifyPayment = async (paymentData) => {
  const response = await api.post(
    "/payments/verify",
    paymentData
  );

  return response.data;
};