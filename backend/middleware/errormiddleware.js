const errorMiddleware=(err,req,res,next)=>{
    console.error("Error:", err.message || err.error?.description || "Internal Server Error");
    
    const statusCode=err.statusCode || 500

    res.status(statusCode).json({
        success:false,
        message:err.message || err.error?.description || "Internal Server Error"
        
    })
}
export default errorMiddleware
