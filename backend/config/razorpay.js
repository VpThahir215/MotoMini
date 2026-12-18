
import "dotenv/config";
import Razorpay from "razorpay";

export const sanitizeEnvValue = (value) =>
    typeof value === "string"
        ? value.trim().replace(/^["']|["']$/g, "").trim()
        : "";

export const getRazorpayConfigStatus = () => {
    const keyId = sanitizeEnvValue(process.env.RAZORPAY_KEY_ID);
    const keySecret = sanitizeEnvValue(process.env.RAZORPAY_KEY_SECRET);

    const keyMode = keyId.startsWith("rzp_live_")
        ? "live"
        : keyId.startsWith("rzp_test_")
          ? "test"
          : "unknown";

    return {
        hasKeyId: Boolean(keyId),
        hasKeySecret: Boolean(keySecret),
        keyMode,
        isValidKeyPrefix: keyMode === "test" || keyMode === "live"
    };
};

const initialKeyId = sanitizeEnvValue(process.env.RAZORPAY_KEY_ID);
const initialKeySecret = sanitizeEnvValue(process.env.RAZORPAY_KEY_SECRET);

const razorpay = initialKeyId
    ? new Razorpay({
          key_id: initialKeyId,
          key_secret: initialKeySecret
      })
    : {
          orders: {
              create: async () => {
                  throw new Error("Razorpay client is not initialized: missing RAZORPAY_KEY_ID");
              },
              fetch: async () => {
                  throw new Error("Razorpay client is not initialized: missing RAZORPAY_KEY_ID");
              }
          },
          payments: {
              fetch: async () => {
                  throw new Error("Razorpay client is not initialized: missing RAZORPAY_KEY_ID");
              }
          }
      };

export default razorpay;
