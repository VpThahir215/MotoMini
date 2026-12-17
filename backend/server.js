import express from 'express'
import connectMongoDb from './config/db.js'
import 'dotenv/config'
import mongoose from 'mongoose'
import errorMiddleware from './middleware/errormiddleware.js'
import cors from 'cors'
import routeAuth from './routes/authRoute.js'
import cookieParser from 'cookie-parser'
import routerProduct from './routes/productRoutes.js'
import routerCart from './routes/cartRoutes.js'
import whishlistRouter from './routes/wishlistRoutes.js'
import orderRouter from './routes/orderRoutes.js'
import uploadRouter from './routes/uploadRoutes.js'
import redisClient from './config/redis.js'
import routerRdis from './routes/redisRoutes.js'
import paymentRouter from './routes/paymentRoutes.js'
import razorpayWebhookRouter from './routes/razorpayWebhookRoutes'


const app=express()
const PORT = process.env.PORT || 3001;
const allowedOrigin = (process.env.CLIENT_URL || "http://localhost:5173")
    .trim()
    .replace(/\/$/, "");

app.set("trust proxy", 1);

app.use(cors({
    origin: allowedOrigin,
    credentials: true
}));
app.use(
  "/api/webhooks/razorpay",
  express.raw({ type: "application/json" }),
  razorpayWebhookRouter
);

app.use(express.json())
app.use(cookieParser())
app.use("/api/redis",routerRdis )
app.use("/api/upload",uploadRouter)
app.use("/api/orders",orderRouter)
app.use("/api/wishlist",whishlistRouter)
app.use("/api/cart",routerCart)
app.use('/api/auth',routeAuth)
app.use('/api/products',routerProduct)
app.use("/api/payments", paymentRouter);
app.get('/',(req,res,next)=>{
      try{
    res.status(201).json({
        massege:"Register page"
    })
  
   }catch(error){
    next(error)
   }
})

app.use(errorMiddleware)
const startServer=async ()=>{
    try{
        await connectMongoDb()
        await redisClient.connect()
        app.listen(PORT,()=>{
            console.log(`Your Server Connected On Port ${PORT}`);
            console.log("MongoDb Connection",mongoose.connection.readyState);
            
            
        })
        
    }catch(error){
        console.log("MongoDb Connection Faild",error.message);
        process.exit(1)
        
    }
}
startServer()
