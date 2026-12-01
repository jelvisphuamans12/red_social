import { useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import { api } from "../api/client";
import { useAuthStore } from "../store/authStore";
import toast from "react-hot-toast";

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const navigate = useNavigate();
  const login = useAuthStore((state) => state.login);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await api.post("/auth/login", { email, password });
      login(res.data.user, res.data.token);
      toast.success("¡Bienvenido de nuevo!");
      navigate("/");
    } catch (error: any) {
      toast.error(error.response?.data?.error || "Error al iniciar sesión");
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#15202b]">
      <form
        onSubmit={handleSubmit}
        className="bg-[#192734] border border-[#38444d] p-8 rounded-2xl shadow-xl w-96"
      >
        <div className="flex flex-col items-center mb-6">
          <img
            src="/logo.png"
            alt="Ayllu Simi"
            className="w-16 h-16 object-contain mb-3"
          />
          <h2 className="text-2xl font-bold text-white">Ayllu Simi</h2>
          <p className="text-sm text-gray-400 mt-1">
            Inicia sesión para continuar
          </p>
        </div>

        <input
          type="email"
          placeholder="Correo electrónico"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="w-full p-3 mb-4 bg-[#253341] border border-[#38444d] rounded-xl text-white outline-none focus:border-sky-500 transition"
          required
        />
        <input
          type="password"
          placeholder="Contraseña"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="w-full p-3 mb-2 bg-[#253341] border border-[#38444d] rounded-xl text-white outline-none focus:border-sky-500 transition"
          required
        />
        <div className="text-right mb-6">
          <Link
            to="/forgot-password"
            className="text-sm text-sky-400 hover:text-sky-300 hover:underline"
          >
            ¿Olvidaste tu contraseña?
          </Link>
        </div>
        <button
          type="submit"
          className="w-full bg-sky-500 text-white font-bold p-3 rounded-xl hover:bg-sky-600 transition"
        >
          Entrar
        </button>
        <p className="text-sm text-center mt-6 text-gray-400">
          ¿Tienes invitación?{" "}
          <Link to="/register" className="text-sky-400 hover:underline">
            Regístrate aquí
          </Link>
        </p>
      </form>
    </div>
  );
}
