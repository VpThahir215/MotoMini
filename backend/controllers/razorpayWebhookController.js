
import { createHmac, timingSafeEqual } from "crypto";

import WebhookEvent from "../models/webhookEventModel.js";
import Order from "../models/orderModel.js";

export const handleRazorpayWebhook = async (req, res) => {
  let eventRecord;

  try {
    // 1. Get webhook signature and event ID
    const signature = req.headers["x-razorpay-signature"];
    const eventId = req.headers["x-razorpay-event-id"];

    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

    // 2. Validate required information
    if (!signature || !eventId || !webhookSecret) {
      return res.status(400).json({
        success: false,
        message: "Missing webhook information"
      });
    }

    // 3. Verify webhook signature using the raw request body
    if (!Buffer.isBuffer(req.body)) {
      return res.status(400).json({
        success: false,
        message: "Invalid webhook body"
      });
    }

    const generatedSignature = createHmac(
      "sha256",
      webhookSecret
    )
      .update(req.body)
      .digest("hex");

    const signatureBuffer = Buffer.from(generatedSignature, "hex");

    const receivedSignatureBuffer = Buffer.from(
      signature,
      "hex"
    );

    if (
      !/^[a-f0-9]{64}$/i.test(signature) ||
      !timingSafeEqual(
        signatureBuffer,
        receivedSignatureBuffer
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid webhook signature"
      });
    }

    // 4. Parse the webhook payload
    const payload = JSON.parse(req.body.toString());

    const event = payload.event;

    // 5. Create a webhook event record
    try {
      eventRecord = await WebhookEvent.create({
        eventId,
        event,
        status: "Processing",
        processingStartedAt: new Date()
      });

    } catch (error) {
      // Handle duplicate event ID
      if (error.code !== 11000) {
        throw error;
      }

      const existingEvent = await WebhookEvent.findOne({
        eventId
      });

      if (!existingEvent) {
        throw new Error("Webhook event record not found");
      }

      // Already completed: ignore duplicate
      if (existingEvent.status === "Completed") {
        return res.status(200).json({
          success: true,
          message: "Event already processed"
        });
      }

      // Allow recovery after five minutes
      const fiveMinutesAgo = new Date(
        Date.now() - 5 * 60 * 1000
      );

      eventRecord = await WebhookEvent.findOneAndUpdate(
        {
          eventId,
          $or: [
            { status: "Failed" },
            {
              status: "Processing",
              processingStartedAt: {
                $lte: fiveMinutesAgo
              }
            }
          ]
        },
        {
          $set: {
            status: "Processing",
            processingStartedAt: new Date(),
            processedAt: null,
            errorMessage: null
          }
        },
        {
          new: true
        }
      );

      // Another request may still be processing this event
      if (!eventRecord) {
        return res.status(500).json({
          success: false,
          message: "Webhook event is currently processing"
        });
      }
    }

    // 6. Handle payment.captured
    if (event === "payment.captured") {
      const payment =
        payload.payload?.payment?.entity;

      if (!payment) {
        throw new Error("Payment information not found");
      }

      if (payment.status !== "captured") {
        throw new Error("Payment is not captured");
      }

      const order = await Order.findOne({
        razorpayOrderId: payment.order_id
      });

      if (!order) {
        throw new Error("MotoMini order not found");
      }

      // Validate amount and currency
      if (
        payment.amount !== Math.round(order.total * 100) ||
        payment.currency !== "INR"
      ) {
        throw new Error("Payment amount or currency mismatch");
      }

      // Never overwrite a refunded order
      if (order.paymentStatus === "Refunded") {
        console.log(
          "Captured payment received for a refunded order:",
          order._id
        );

      } else if (order.paymentStatus === "Paid") {

        // Allow duplicate processing only for the same payment
        if (
          order.razorpayPaymentId !== payment.id
        ) {
          throw new Error(
            "Order already paid with a different payment"
          );
        }

      } else {

        // Update only if the order is still pending
        const updatedOrder = await Order.findOneAndUpdate(
          {
            _id: order._id,
            paymentStatus: "Pending"
          },
          {
            $set: {
              paymentStatus: "Paid",
              razorpayPaymentId: payment.id
            }
          },
          {
            new: true
          }
        );

        // Check whether another process updated the order
        if (!updatedOrder) {
          const latestOrder = await Order.findById(order._id);

          if (
            latestOrder?.paymentStatus !== "Paid" ||
            latestOrder?.razorpayPaymentId !== payment.id
          ) {
            throw new Error(
              "Could not update payment status"
            );
          }
        }
      }
    }

    // 7. payment.failed is recorded, but the order
    // remains Pending so the customer can retry payment.
    if (event === "payment.failed") {
      console.log("Razorpay payment failed:", eventId);
    }

    // 8. Mark the event as completed
    eventRecord.status = "Completed";
    eventRecord.processedAt = new Date();
    eventRecord.errorMessage = null;

    await eventRecord.save();

    return res.status(200).json({
      success: true,
      message: "Webhook processed successfully"
    });

  } catch (error) {
    console.error("Razorpay Webhook Error:", error.message);

    // 9. Mark the event as failed so it can be retried
    if (eventRecord) {
      try {
        eventRecord.status = "Failed";
        eventRecord.errorMessage = error.message;

        await eventRecord.save();
      } catch (saveError) {
        console.error(
          "Could not update webhook event:",
          saveError.message
        );
      }
    }

    return res.status(500).json({
      success: false,
      message: "Webhook processing failed"
    });
  }
};
