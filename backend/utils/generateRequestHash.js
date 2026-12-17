
import { createHash } from "crypto";

export const generateRequestHash = (products, customer) => {

    const normalizedProducts = products
        .map((item) => ({
            productId: String(item.productId),
            quantity: Number(item.quantity)
        }))
        .sort((a, b) =>
            a.productId.localeCompare(b.productId)
        );

    const normalizedCustomer = {
        name: customer.name.trim(),
        email: customer.email.trim().toLowerCase(),
        phone: customer.phone.trim(),
        address: customer.address.trim(),
        city: customer.city.trim(),
        state: customer.state.trim(),
        pinCode: customer.pinCode.trim(),
        country: customer.country.trim()
    };

    const requestData = JSON.stringify({
        products: normalizedProducts,
        customer: normalizedCustomer
    });

    return createHash("sha256")
        .update(requestData)
        .digest("hex");
};
