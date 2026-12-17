import { register,loginUser,getAllUsers,updateUser,logoutUser } from "../services/authService.js";
import jwt from 'jsonwebtoken'
import User from "../models/authModels.js";
import {createHash}from 'crypto'
import { verifyOtp } from "../utils/otpStorage.js";

const hashToken = (token) => {
    return createHash('sha256')
        .update(token)
        .digest('hex');
};
const isProduction =
  process.env.NODE_ENV === "production" ||
  process.env.RENDER === "true" ||
  Boolean(process.env.CLIENT_URL?.trim().startsWith("https://"));

const cookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: isProduction ? "none" : "lax",
  path: "/"
};

const clearAuthCookies = (res) => {
  res.clearCookie("accessToken", cookieOptions);
  res.clearCookie("refreshToken", cookieOptions);
};

export const authRegister=async (req,res,next)=>{
    try{
        const user=await register(req.body)
        res.status(201).json({
            message:"Registration Successfull.Please verify your email using the OTP sent to you.",
            data:user
        })

    }
    catch(err){
        next(err)
    }
};
export const authLogin = async (req, res, next) => {
  try {
    const user = await loginUser(req.body);

    // Set access token cookie
    res.cookie("accessToken", user.accessToken, {
      ...cookieOptions,
      maxAge: 60 * 1000
    });

    // Set refresh token cookie
    res.cookie("refreshToken", user.refreshToken, {
      ...cookieOptions,
      maxAge: 7 * 24 * 60 * 60 * 1000
    });

    return res.status(201).json({
      success: true,
      message: "Login successful",
      user: {
        id: user.data._id,
        name: user.data.name,
        email: user.data.email,
        role: user.data.role,
        isBlocked: user.data.isBlocked
      }
    });

  } catch (error) {
    next(error);
  }
};

export const refreshAccessToken = async (req, res) => {
  try {
    // 1. Get refresh token from cookie
    const refreshToken = req.cookies?.refreshToken;

    if (!refreshToken) {
      clearAuthCookies(res);
      return res.status(401).json({
        success: false,
        message: "Refresh token not provided. Please login again."
      });
    }
    
    // 2. Verify refresh token
    const decoded = jwt.verify(
      refreshToken,
      process.env.REFRESH_TOKEN_SECRET
    );

    // 3. Find user
    const user = await User.findById(decoded.id)
      .select("+refreshTokenHash");

    if (!user || user.isBlocked) {
      clearAuthCookies(res);
      return res.status(401).json({
        success: false,
        message: "User not found or blocked. Please login again."
      });
    }

    // 4. Compare refresh token hash
    const hashedToken = hashToken(refreshToken);

    if (hashedToken !== user.refreshTokenHash) {
      clearAuthCookies(res);
      return res.status(401).json({
        success: false,
        message: "Invalid refresh token. Please login again."
      });
    }

    // 5. Generate new access token
    const newAccessToken = jwt.sign(
      { id: user._id },
      process.env.ACCESS_TOKEN_SECRET,
      { expiresIn: "1m" }
    );

    // 6. Set new access token cookie
    res.cookie("accessToken", newAccessToken, {
      ...cookieOptions,
      maxAge: 60 * 1000
    });

    return res.status(200).json({
      success: true,
      message: "Access token refreshed"
    });

  } catch (error) {
    console.error("REFRESH ERROR:", error.name);
    clearAuthCookies(res);

    return res.status(401).json({
      success: false,
      message: "Invalid or expired refresh token. Please login again."
    });
  }
};
export const getAllUsersAdmin = async (req, res, next) => {
    try {
        const users = await getAllUsers();

        return res.status(200).json({
            success: true,
            users
        });
    } catch (error) {
        next(error);
    }
};
export const updateUserAdmin = async (req, res, next) => {
  try {
    const updatedUser = await updateUser(
      req.params.id,
      req.body
    );

    return res.status(200).json({
      success: true,
      message: "User updated successfully",
      user: updatedUser
    });

  } catch (error) {
    next(error);
  }
};
export const verifyEmailOtp = async (req, res, next) => {
    try {
        const { email, otp } = req.body;

        if (!email || !otp) {
            return res.status(400).json({
                success: false,
                message: "Email and OTP are required"
            });
        }

        await verifyOtp(email, otp);

        return res.status(200).json({
            success: true,
            message: "Email verified successfully"
        });

    } catch (error) {
        next(error);
    }
};
export const authLogout = async (req, res, next) => {
    try {
        const refreshToken = req.cookies?.refreshToken;

        // Remove the refresh token hash from MongoDB
        await logoutUser(refreshToken);

        // Remove both cookies from the browser
        clearAuthCookies(res);

        return res.status(200).json({
            success: true,
            message: "Logout successful"
        });

    } catch (error) {
        next(error);
    }
};