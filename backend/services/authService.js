import User from "../models/authModels.js";
import jwt from 'jsonwebtoken'
import bcrypt from 'bcryptjs'
import 'dotenv/config'
import {createHash} from 'crypto'
import { createAndStoreOtp } from "../utils/otpStorage.js";


const hashToken = (token) => {
    return createHash('sha256')
        .update(token)
        .digest('hex');
};

export const register=async ({name,email,password,role,isblocked})=>{

    const existingUser=await User.findOne({email})
    if(existingUser){
        throw new Error("Email already registered");
    }
    const hashedPassword=await bcrypt.hash(password,10)
    const data=await User.create({name,email,password:hashedPassword,isEmailVerified:false})
    await createAndStoreOtp(email)
    return data
};
export const loginUser = async ({ email, password }) => {

    const data = await User.findOne({ email });
    console.log("dataaaaaa",data);
    

    if (!data) {
        throw new Error('Invalid email or password');
    }

    const isCompare = await bcrypt.compare(password, data.password);

    if (!isCompare) {
        throw new Error('Invalid email or password');
    }

    // Common payload
    const payload = {
        id: data._id
    };
    console.log("ACCESS:", !!process.env.ACCESS_TOKEN_SECRET);
console.log("REFRESH:", !!process.env.REFRESH_TOKEN_SECRET);

    // Generate access token
    const accessToken = jwt.sign(
        payload,
        process.env.ACCESS_TOKEN_SECRET,
        {
            expiresIn: '1m'
        }
    );

    // Generate refresh token
    const refreshToken = jwt.sign(
        payload,
        process.env.REFRESH_TOKEN_SECRET,
        {
            expiresIn: '7d'
        }
    );

    // Hash refresh token
    const hashedRefreshToken = hashToken(refreshToken);

    // Store hashed refresh token in database
    data.refreshTokenHash = hashedRefreshToken;

    console.log(" first  LOGIN HASH:", hashedRefreshToken);
    await data.save();
    console.log("LOGIN HASH:", hashedRefreshToken);
    

    return {
        data,
        accessToken,
        refreshToken
    };
};
export const getAllUsers = async () => {
    const users = await User.find()
        .select("-password -refreshTokenHash")
        .sort({ createdAt: -1 });

    return users;
};

export const updateUser = async (id, userData) => {
  const { role, isBlocked } = userData;

  const user = await User.findById(id);

  if (!user) {
    const error = new Error("User not found");
    error.statusCode = 404;
    throw error;
  }

  if (role !== undefined) user.role = role;
  if (isBlocked !== undefined) user.isBlocked = isBlocked;

  await user.save();

  return await User.findById(id).select("-password -refreshTokenHash");
};
// authService.js

export const logoutUser = async (refreshToken) => {
    if (!refreshToken) {
        return;
    }

    // Decode the token to identify the user.
    // We don't need to verify its expiry to revoke it.
    const decoded = jwt.decode(refreshToken);

    if (!decoded?.id) {
        return;
    }

    const user = await User.findById(decoded.id)
        .select("+refreshTokenHash");

    if (!user) {
        return;
    }

    // Make sure the provided token matches the stored token hash.
    const hashedToken = hashToken(refreshToken);

    if (hashedToken === user.refreshTokenHash) {
        user.refreshTokenHash = undefined;
        await user.save();
    }
};