import axios from 'axios';

const api = axios.create({
    baseURL: "https://motomini.onrender.com/api",
    withCredentials: true
});

let refreshPromise = null;

const AUTH_SKIP_REFRESH_PATHS = [
    '/auth/refresh',
    '/auth/login',
    '/auth/register',
    '/auth/verify-email'
];

// Response interceptor
api.interceptors.response.use(
    (response) => {
        return response;
    },

    async (error) => {
        const originalRequest = error.config;
        const requestUrl = originalRequest?.url || '';

        const shouldSkipRefresh = AUTH_SKIP_REFRESH_PATHS.some((path) =>
            requestUrl.includes(path)
        );

        if (
            error.response?.status === 401 &&
            originalRequest &&
            !originalRequest._retry &&
            !shouldSkipRefresh
        ) {
            originalRequest._retry = true;

            try {
                if (!refreshPromise) {
                    refreshPromise = api.post('/auth/refresh').finally(() => {
                        refreshPromise = null;
                    });
                }

                await refreshPromise;

                return api(originalRequest);
            } catch (refreshError) {
                localStorage.removeItem('user');
                localStorage.removeItem('admin');
                return Promise.reject(refreshError);
            }
        }

        return Promise.reject(error);
    }
);

export default api;