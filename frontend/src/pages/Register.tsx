import { useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import { api } from "../api/client";
import { useAuthStore } from "../store/authStore";
import toast from "react-hot-toast";

export default function Register() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [securityQuestion, setSecurityQuestion] = useState("");
  const [securityAnswer, setSecurityAnswer] = useState("");
  const navigate = useNavigate();
  const login = useAuthStore((state) => state.login);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const trimmedQuestion = securityQuestion.trim();
    const trimmedAnswer = securityAnswer.trim();

    if (
      (trimmedQuestion && !trimmedAnswer) ||
      (!trimmedQuestion && trimmedAnswer)
    ) {
      toast.error("Completa tanto la pregunta como la respuesta de seguridad.");
      return;
    }

    try {
      const payload: Record<string, string> = {
        name,
        email,
        password,
        inviteCode,
      };

      if (trimmedQuestion && trimmedAnswer) {
        payload.securityQuestion = trimmedQuestion;
        payload.securityAnswer = trimmedAnswer;
      }

      const res = await api.post("/auth/register", payload);
      login(res.data.user, res.data.token);
      toast.success("¡Cuenta creada con éxito!");
      navigate("/");
    } catch (error: any) {
      toast.error(error.response?.data?.error || "Error al registrarse");
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#15202b] py-10">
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
          <h2 className="text-2xl font-bold text-white">Únete a Ayllu Simi</h2>
          <p className="text-sm text-gray-400 mt-1">
            Necesitas un código de invitación
          </p>
        </div>

        <input
          type="text"
          placeholder="Nombre completo"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full p-3 mb-3 bg-[#253341] border border-[#38444d] rounded-xl text-white outline-none focus:border-sky-500 transition"
          required
        />
        <input
          type="email"
          placeholder="Correo electrónico"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="w-full p-3 mb-3 bg-[#253341] border border-[#38444d] rounded-xl text-white outline-none focus:border-sky-500 transition"
          required
        />
        <input
          type="password"
          placeholder="Contraseña"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="w-full p-3 mb-3 bg-[#253341] border border-[#38444d] rounded-xl text-white outline-none focus:border-sky-500 transition"
          required
        />
        <input
          type="text"
          placeholder="Código de invitación (ej. 6872ADF0)"
          value={inviteCode}
          onChange={(e) => setInviteCode(e.target.value)}
          className="w-full p-3 mb-3 bg-[#253341] border border-[#38444d] rounded-xl text-white uppercase outline-none focus:border-sky-500 transition"
          required
        />

        <div className="border-t border-[#38444d] pt-4 mt-2 mb-4">
          <p className="text-xs text-gray-400 mb-3">
            Opcional: Recuperación de cuenta
          </p>
          <input
            type="text"
            placeholder="Pregunta de seguridad"
            value={securityQuestion}
            onChange={(e) => setSecurityQuestion(e.target.value)}
            className="w-full p-3 mb-3 bg-[#253341] border border-[#38444d] rounded-xl text-white outline-none focus:border-sky-500 transition text-sm"
          />
          <input
            type="text"
            placeholder="Respuesta de seguridad"
            value={securityAnswer}
            onChange={(e) => setSecurityAnswer(e.target.value)}
            className="w-full p-3 bg-[#253341] border border-[#38444d] rounded-xl text-white outline-none focus:border-sky-500 transition text-sm"
          />
        </div>

        <button
          type="submit"
          className="w-full bg-sky-500 text-white font-bold p-3 rounded-xl hover:bg-sky-600 transition"
        >
          Crear Cuenta
        </button>
        <p className="text-sm text-center mt-4 text-gray-400">
          ¿Ya tienes cuenta?{" "}
          <Link to="/login" className="text-sky-400 hover:underline">
            Inicia sesión
          </Link>
        </p>
      </form>
    </div>
  );
}
