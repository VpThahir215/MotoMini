
import React, { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import toast from "react-hot-toast";

import {
  placeOrder,
  createPaymentOrder,
  verifyPayment,
} from "../services/orderService";

import {
  FiLock,
  FiDollarSign,
  FiCreditCard,
} from "react-icons/fi";

import { FaUniversity } from "react-icons/fa";

// Load Razorpay Checkout SDK
const loadRazorpayScript = () => {
  if (window.Razorpay) {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    const script = document.createElement("script");

    script.src = "https://checkout.razorpay.com/v1/checkout.js";

    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);

    document.body.appendChild(script);
  });
};

const Checkout = () => {
  const [payment, setPayment] = useState("cod");
  const [isProcessing, setIsProcessing] = useState(false);

  const { state } = useLocation();
  const navigate = useNavigate();

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const phoneRegex = /^[0-9]{10}$/;

  // Get or rotate idempotency key when checkout payload changes
  const getCheckoutIdempotencyKey = (payloadSnapshot) => {
    const serialized = JSON.stringify(payloadSnapshot);
    const savedKey = sessionStorage.getItem("checkoutIdempotencyKey");
    const savedHash = sessionStorage.getItem("checkoutIdempotencyHash");

    if (savedKey && savedHash === serialized) {
      return savedKey;
    }

    const newKey = crypto.randomUUID();
    sessionStorage.setItem("checkoutIdempotencyKey", newKey);
    sessionStorage.setItem("checkoutIdempotencyHash", serialized);
    return newKey;
  };

  const clearCheckoutIdempotency = () => {
    sessionStorage.removeItem("checkoutIdempotencyKey");
    sessionStorage.removeItem("checkoutIdempotencyHash");
  };

  const product = state?.product;
  const cartItems = state?.cartItems || [];

  const items = cartItems.length
    ? cartItems
    : product
      ? [product]
      : [];

  const isBuyNow = !!product;

  const [quantity, setQuantity] = useState(product?.quantity || 1);

  const subtotal = isBuyNow
    ? product.price * quantity
    : items.reduce(
        (total, item) => total + item.price * item.quantity,
        0
      );

  const finalTotal = Math.round(subtotal);

  const [formData, setFormData] = useState({
    name: "",
    email: "",
    phone: "",
    address: "",
    city: "",
    state: "",
    pinCode: "",
    country: "",
  });

  const handleChange = (e) => {
    setFormData({
      ...formData,
      [e.target.name]: e.target.value,
    });
  };

  const handlePlaceOrder = async () => {
    if (isProcessing) return;

    // 1. Validate customer details
    if (!formData.name.trim()) {
      toast.error("Please enter your full name.");
      return;
    }

    if (!emailRegex.test(formData.email)) {
      toast.error("Please enter a valid email address.");
      return;
    }

    if (!phoneRegex.test(formData.phone)) {
      toast.error("Phone number must contain exactly 10 digits.");
      return;
    }

    if (!formData.address.trim()) {
      toast.error("Please enter your address.");
      return;
    }

    if (!formData.city.trim()) {
      toast.error("Please enter your city.");
      return;
    }

    if (!formData.state.trim()) {
      toast.error("Please enter your state.");
      return;
    }

    if (!formData.pinCode.trim()) {
      toast.error("Please enter your pin code.");
      return;
    }

    if (!formData.country.trim()) {
      toast.error("Please enter your country.");
      return;
    }

    if (items.length === 0) {
      toast.error("Your cart is empty.");
      return;
    }

    if (
      !Number.isInteger(quantity) ||
      quantity < 1
    ) {
      toast.error("Please select a valid quantity.");
      return;
    }

    const orderProducts = isBuyNow
      ? [{ ...product, quantity }]
      : items;

    const formattedProducts = orderProducts.map((item) => ({
      productId: item._id,
      quantity: item.quantity,
    }));

    const order = {
      customer: formData,
      paymentMethod: payment,
      products: formattedProducts,
    };

    const requestIdempotencyKey = getCheckoutIdempotencyKey({
      paymentMethod: payment,
      products: formattedProducts,
      customer: formData,
    });

    try {
      setIsProcessing(true);

      // 2. Cash on Delivery
      if (payment === "cod") {
        await placeOrder(order, requestIdempotencyKey);

        clearCheckoutIdempotency();

        toast.success("Order placed successfully!");

        navigate("/orderSucces");
        return;
      }

      // 3. Load Razorpay SDK
      const isScriptLoaded = await loadRazorpayScript();

      if (!isScriptLoaded) {
        throw new Error("Razorpay SDK failed to load.");
      }

      // 4. Create Razorpay order through backend
      let response;
      try {
        response = await createPaymentOrder(
          order.products,
          formData,
          requestIdempotencyKey,
          payment
        );
      } catch (createOrderError) {
        // Keep the key on network/5xx errors so a retry can recover an already-created order;
        // rotate only on 4xx client/conflict rejections so the user is never stuck.
        const status = createOrderError.response?.status;
        if (status && status >= 400 && status < 500) {
          clearCheckoutIdempotency();
        }
        throw createOrderError;
      }

      if (!response?.success || !response?.order) {
        throw new Error("Unable to create payment order.");
      }

      const razorpayOrder = response.order;

      if (!response.key || !razorpayOrder.id) {
        throw new Error("Invalid Razorpay order response.");
      }

      // 5. Configure Razorpay Checkout
      const options = {
        key: response.key,
        amount: razorpayOrder.amount,
        currency: razorpayOrder.currency,
        name: "MotoMini",
        description: "Miniature Motorcycle Purchase",
        order_id: razorpayOrder.id,

        prefill: {
          name: formData.name,
          email: formData.email,
          contact: formData.phone,
        },

        theme: {
          color: "#D3AF37",
        },

        // Razorpay payment success callback
        handler: async function (paymentResponse) {
          try {
            // 6. Verify payment with MotoMini backend
            const verification = await verifyPayment({
              razorpay_order_id:
                paymentResponse.razorpay_order_id,

              razorpay_payment_id:
                paymentResponse.razorpay_payment_id,

              razorpay_signature:
                paymentResponse.razorpay_signature,
            });

            if (!verification?.success) {
              throw new Error(
                verification?.message ||
                  "Payment verification failed."
              );
            }

            // Only navigate after backend verification
            clearCheckoutIdempotency();

            toast.success("Payment successful! Order confirmed.");

            navigate("/orderSucces");

          } catch (error) {
            console.error(
              "Payment verification error:",
              error.response?.data || error
            );

            if (error.response?.status === 401) {
              toast.error("Your session has expired. Please login again.");
              navigate("/login", { replace: true });
              return;
            }

            toast.error(
              error.response?.data?.message ||
                error.message ||
                "Payment verification failed. Please contact support."
            );

          } finally {
            setIsProcessing(false);
          }
        },

        // Customer closes Razorpay popup
        modal: {
          ondismiss: function () {
            console.log("Razorpay Checkout closed.");

            setIsProcessing(false);
          },
        },
      };

      // 7. Create Razorpay instance
      const razorpayInstance = new window.Razorpay(options);

      // 8. Handle payment failure
      razorpayInstance.on(
        "payment.failed",
        function (response) {
          console.error(
            "Razorpay payment failed:",
            response.error
          );

          toast.error(
            response.error?.description ||
              "Payment failed. Please try again."
          );

          setIsProcessing(false);
        }
      );

      // 9. Open Razorpay popup
      razorpayInstance.open();

    } catch (error) {
      console.error(
        "Payment error:",
        error.response?.data || error
      );

      if (error.response?.status === 401) {
        toast.error("Your session has expired. Please login again.");
        setIsProcessing(false);
        navigate("/login", { replace: true });
        return;
      }

      const message =
        error.response?.data?.message ||
        error.message ||
        "Something went wrong. Please try again.";

      toast.error(message);

      setIsProcessing(false);
    }
  };

  return (
    <div className="min-h-screen bg-black text-white">
      <section className="border-y border-black py-20">
        <div className="max-w-3xl mx-auto text-center">
          <h1 className="text-6xl font-bold uppercase mt-6">
            Complete Your{" "}
            <span className="text-yellow-500">Order</span>
          </h1>

          <p className="text-gray-400 mt-8 text-xl max-w-xl mx-auto leading-8">
            Complete your purchase and bring your favorite miniature
            motorcycles home.
          </p>
        </div>
      </section>

      <div className="max-w-7xl mx-auto py-16 px-6">
        <div className="grid lg:grid-cols-3 gap-10">
          <div className="lg:col-span-2">
            <h2 className="text-yellow-500 uppercase tracking-[4px] font-semibold">
              Contact Information
            </h2>

            <div className="mt-10 space-y-8">
              {[
                {
                  name: "name",
                  label: "Full Name",
                  type: "text",
                  placeholder: "Your name",
                },
                {
                  name: "email",
                  label: "Email Address",
                  type: "email",
                  placeholder: "your@email.com",
                },
                {
                  name: "phone",
                  label: "Phone Number",
                  type: "tel",
                  placeholder: "10-digit phone number",
                },
              ].map((field) => (
                <div key={field.name}>
                  <label className="block uppercase text-xs tracking-[3px] text-gray-400 mb-3">
                    {field.label}
                  </label>

                  <input
                    type={field.type}
                    name={field.name}
                    value={formData[field.name]}
                    onChange={handleChange}
                    placeholder={field.placeholder}
                    className="w-full bg-[#141414] border border-yellow-900 px-5 py-4 outline-none focus:border-yellow-500"
                  />
                </div>
              ))}
            </div>

            <h2 className="text-yellow-500 uppercase tracking-[4px] font-semibold border-b border-yellow-900 pb-6 mt-16">
              Shipping Address
            </h2>

            <div className="mt-10">
              <label className="block uppercase text-xs tracking-[3px] text-gray-400 mb-3">
                Address
              </label>

              <input
                name="address"
                value={formData.address}
                onChange={handleChange}
                type="text"
                placeholder="Your address"
                className="w-full bg-[#141414] border border-yellow-900 px-5 py-4 outline-none focus:border-yellow-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-6 mt-8">
              {[
                {
                  name: "city",
                  label: "City",
                  placeholder: "City",
                },
                {
                  name: "state",
                  label: "State",
                  placeholder: "State",
                },
                {
                  name: "pinCode",
                  label: "Pin Code",
                  placeholder: "PIN code",
                },
                {
                  name: "country",
                  label: "Country",
                  placeholder: "Country",
                },
              ].map((field) => (
                <div key={field.name}>
                  <label className="block uppercase text-xs tracking-[3px] text-gray-400 mb-3">
                    {field.label}
                  </label>

                  <input
                    name={field.name}
                    value={formData[field.name]}
                    onChange={handleChange}
                    type="text"
                    placeholder={field.placeholder}
                    className="w-full bg-[#141414] border border-yellow-900 px-5 py-4 outline-none focus:border-yellow-500"
                  />
                </div>
              ))}
            </div>

            <h2 className="text-yellow-500 uppercase tracking-[4px] font-semibold border-b border-yellow-900 pb-6 mt-16">
              Payment Method
            </h2>

            <div className="mt-10 border border-yellow-900">
              {[
                {
                  value: "cod",
                  title: "Cash on Delivery",
                  description: "Pay when your order arrives",
                  icon: (
                    <FiDollarSign className="text-yellow-500 text-2xl" />
                  ),
                },
                {
                  value: "upi",
                  title: "UPI",
                  description: "GPay, PhonePe, Paytm & more",
                  icon: <span className="text-2xl">💳</span>,
                },
                {
                  value: "card",
                  title: "Credit / Debit Card",
                  description: "Visa, Mastercard, RuPay",
                  icon: (
                    <FiCreditCard className="text-yellow-500 text-2xl" />
                  ),
                },
                {
                  value: "bank",
                  title: "Net Banking",
                  description: "All major banks supported",
                  icon: (
                    <FaUniversity className="text-yellow-500 text-2xl" />
                  ),
                },
              ].map((method) => (
                <label
                  key={method.value}
                  className={`flex items-center gap-5 p-6 border-b border-yellow-900 cursor-pointer transition ${
                    payment === method.value
                      ? "bg-[#171300]"
                      : "bg-[#111]"
                  }`}
                >
                  <input
                    type="radio"
                    name="payment"
                    value={method.value}
                    checked={payment === method.value}
                    onChange={() => setPayment(method.value)}
                    className="accent-yellow-500 w-5 h-5"
                  />

                  {method.icon}

                  <div>
                    <h3 className="font-semibold text-lg">
                      {method.title}
                    </h3>

                    <p className="text-gray-500 text-sm">
                      {method.description}
                    </p>
                  </div>
                </label>
              ))}
            </div>

            <button
              type="button"
              onClick={handlePlaceOrder}
              disabled={isProcessing}
              className="w-full mt-12 bg-yellow-500 text-black py-5 uppercase tracking-[4px] font-bold hover:bg-yellow-400 transition disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isProcessing
                ? "Processing..."
                : "Place Order →"}
            </button>

            <div className="flex justify-center items-center gap-2 mt-6 text-gray-500 text-sm">
              <FiLock className="text-yellow-500" />

              <span>
                Your payment information is secure & encrypted.
              </span>
            </div>
          </div>

          <div className="lg:col-span-1">
            <div className="sticky top-28 bg-[#111] border border-yellow-700 rounded-lg overflow-hidden">
              <div className="border-b border-yellow-700 p-6">
                <h2 className="text-yellow-500 uppercase tracking-[3px] font-semibold">
                  Order Summary
                </h2>
              </div>

              <div className="p-6 space-y-6">
                {items.map((item) => {
                  const itemQuantity = isBuyNow
                    ? quantity
                    : item.quantity;

                  const imageUrl =
                    typeof item.image === "string"
                      ? item.image
                      : item.image?.url;

                  return (
                    <div key={item._id}>
                      <div className="flex gap-4">
                        <img
                          src={imageUrl}
                          alt={item.name}
                          className="w-20 h-20 rounded-lg object-cover"
                        />

                        <div className="flex-1">
                          <h3 className="font-semibold">
                            {item.name}
                          </h3>

                          {isBuyNow ? (
                            <div className="flex items-center border border-yellow-700 rounded-md w-fit mt-3">
                              <button
                                type="button"
                                onClick={() =>
                                  quantity > 1 &&
                                  setQuantity(quantity - 1)
                                }
                                className="w-8 h-8 hover:bg-yellow-500 hover:text-black"
                              >
                                -
                              </button>

                              <span className="w-10 text-center">
                                {quantity}
                              </span>

                              <button
                                type="button"
                                onClick={() =>
                                  setQuantity(quantity + 1)
                                }
                                className="w-8 h-8 hover:bg-yellow-500 hover:text-black"
                              >
                                +
                              </button>
                            </div>
                          ) : (
                            <p className="text-gray-400 mt-2">
                              Quantity: {item.quantity}
                            </p>
                          )}

                          <p className="text-yellow-500 font-bold mt-2">
                            ₹
                            {(item.price * itemQuantity).toFixed(2)}
                          </p>
                        </div>
                      </div>

                      <hr className="border-yellow-700 mt-6" />
                    </div>
                  );
                })}

                <div className="flex justify-between">
                  <span className="text-gray-400">
                    Subtotal
                  </span>

                  <span>₹{subtotal.toFixed(2)}</span>
                </div>

                <div className="flex justify-between">
                  <span className="text-gray-400">
                    Shipping
                  </span>

                  <span className="text-green-400">
                    FREE
                  </span>
                </div>

                <div className="flex justify-between">
                  <span className="text-gray-400">
                    Delivery
                  </span>

                  <span className="text-green-400">
                    FREE
                  </span>
                </div>

                <div className="flex justify-between">
                  <span className="text-gray-400">
                    Discount
                  </span>

                  <span>₹0.00</span>
                </div>

                <hr className="border-yellow-700" />

                <div className="flex justify-between items-center">
                  <span className="text-xl font-semibold uppercase">
                    Total
                  </span>

                  <span className="text-3xl font-bold text-yellow-500">
                    ₹{finalTotal.toFixed(2)}
                  </span>
                </div>

                <p className="text-center text-sm text-gray-500">
                  Taxes included where applicable.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Checkout;
