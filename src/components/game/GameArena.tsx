"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import Image from "next/image";
import {
  StudentRegistration,
  Question,
  GameCard,
  ArgumentSubmission,
  VerificationFeedback,
  GameSession,
  ScoreBreakdown,
  CognitiveLevel,
  LevelScoreSummary,
} from "@/types";
import {
  getFilteredQuestions,
  getUsedQuestionIds,
  updateGameSession,
  saveSessionAnswer,
  uploadArgumentAudio,
} from "@/lib/supabase";
import { shuffleArray, evaluateArgument } from "@/lib/game-engine";
import { playCardClick, playTimerTick, unlockAudio } from "@/lib/audio";
import { formatTime } from "@/lib/utils";
import { ArgumentModal } from "./ArgumentModal";
import { FeedbackModal } from "./FeedbackModal";
import {
  Clock,
  CheckCircle2,
  Sparkles,
  RotateCcw,
  Users,
  User,
  HelpCircle,
} from "lucide-react";
import { motion } from "framer-motion";

interface GameArenaProps {
  student: StudentRegistration;
  session: GameSession;
  timeLimitSeconds: number;
  onGameFinished: (session: GameSession, breakdown: ScoreBreakdown) => void;
  onExitGame: () => void;
}

/**
 * Mengubah indeks 0 -> A, 1 -> B, ..., 19 -> T, 25 -> Z, 26 -> AA, dst.
 */
function getLetterCode(index: number): string {
  let code = "";
  let n = index;
  while (n >= 0) {
    code = String.fromCharCode(65 + (n % 26)) + code;
    n = Math.floor(n / 26) - 1;
  }
  return code;
}

const LEVEL_ORDER: CognitiveLevel[] = ["Easy", "Medium", "HOTS"];
const MAX_ATTEMPTS_PER_LEVEL = 3;
const LEVEL_LABELS: Record<CognitiveLevel, string> = {
  Easy: "Level 1: Mudah",
  Medium: "Level 2: Sedang",
  HOTS: "Level 3: HOTS",
};

export function GameArena({
  student,
  session,
  timeLimitSeconds,
  onGameFinished,
  onExitGame,
}: GameArenaProps) {
  const [questions, setQuestions] = useState<Question[]>([]);
  const [questionCards, setQuestionCards] = useState<GameCard[]>([]);
  const [answerCards, setAnswerCards] = useState<GameCard[]>([]);

  const [currentLevelIndex, setCurrentLevelIndex] = useState<number>(0);
  const [attemptsLeft, setAttemptsLeft] = useState<number>(MAX_ATTEMPTS_PER_LEVEL);

  const [selectedQuestionCard, setSelectedQuestionCard] = useState<GameCard | null>(null);
  const [selectedAnswerCard, setSelectedAnswerCard] = useState<GameCard | null>(null);

  const [timeLeft, setTimeLeft] = useState<number>(timeLimitSeconds);
  const [timeSpent, setTimeSpent] = useState<number>(0);
  const [isTimerRunning, setIsTimerRunning] = useState<boolean>(true);

  const [matchedPairsCount, setMatchedPairsCount] = useState<number>(0);
  const [correctAnswersCount, setCorrectAnswersCount] = useState<number>(0);

  // Modals state
  const [isArgumentModalOpen, setIsArgumentModalOpen] = useState(false);
  const [currentFeedback, setCurrentFeedback] = useState<VerificationFeedback | null>(null);
  const [loadingArena, setLoadingArena] = useState(true);

  // Refs to avoid stale closures
  const isFinishedRef = useRef(false);
  const correctAnswersRef = useRef(0);
  const argumentScoresRef = useRef<number[]>([]);
  const timeSpentRef = useRef(0);
  const questionsRef = useRef<Question[]>([]);
  const sessionRef = useRef(session);
  const levelPoolsRef = useRef<Record<CognitiveLevel, Question[]>>({
    Easy: [],
    Medium: [],
    HOTS: [],
  });
  const pendingNextLevelIndexRef = useRef<number | null>(null);
  const levelResultsRef = useRef<Record<CognitiveLevel, LevelScoreSummary>>({
    Easy: { level: "Easy", label: LEVEL_LABELS.Easy, completed: false, attemptsUsed: 0, argumentScore: 0 },
    Medium: { level: "Medium", label: LEVEL_LABELS.Medium, completed: false, attemptsUsed: 0, argumentScore: 0 },
    HOTS: { level: "HOTS", label: LEVEL_LABELS.HOTS, completed: false, attemptsUsed: 0, argumentScore: 0 },
  });

  sessionRef.current = session;
  correctAnswersRef.current = correctAnswersCount;
  timeSpentRef.current = timeSpent;
  questionsRef.current = questions;

  const isUnlimited = timeLimitSeconds <= 0;

  const setupLevelArena = useCallback((lvlIdx: number) => {
    const lvl = LEVEL_ORDER[lvlIdx];
    const pool = levelPoolsRef.current[lvl] || [];
    setCurrentLevelIndex(lvlIdx);
    setAttemptsLeft(MAX_ATTEMPTS_PER_LEVEL);
    setSelectedQuestionCard(null);
    setSelectedAnswerCard(null);
    setQuestions(pool);
    questionsRef.current = pool;

    const qCards: GameCard[] = pool.map((q, idx) => ({
      id: `qcard_${lvl}_${q.id}_${idx}`,
      questionId: q.id,
      type: "question",
      content: q.question_text,
      imageUrl: q.question_image_url || null,
      isSelected: false,
      isMatched: false,
      isLocked: false,
    }));

    const aCards: GameCard[] = shuffleArray(pool).map((q, idx) => ({
      id: `acard_${lvl}_${q.id}_${idx}`,
      questionId: q.id,
      type: "answer",
      content: q.answer_text,
      imageUrl: q.answer_image_url || null,
      isSelected: false,
      isMatched: false,
      isLocked: false,
    }));

    setQuestionCards(qCards);
    setAnswerCards(aCards);
  }, []);

  // Inisialisasi Arena 3 Level Berjenjang (Mudah -> Sedang -> HOTS)
  // Soal yang sudah cocok & benar oleh pasangan sebelumnya tidak digunakan lagi.
  useEffect(() => {
    async function loadCards() {
      setLoadingArena(true);

      const [usedIds, easyAll, mediumAll, hotsAll] = await Promise.all([
        getUsedQuestionIds(student.roomCode),
        getFilteredQuestions({
          difficulty: "Easy",
          subject: student.subject,
          topic: student.topic,
          semester: student.semester,
        }),
        getFilteredQuestions({
          difficulty: "Medium",
          subject: student.subject,
          topic: student.topic,
          semester: student.semester,
        }),
        getFilteredQuestions({
          difficulty: "HOTS",
          subject: student.subject,
          topic: student.topic,
          semester: student.semester,
        }),
      ]);

      const maxCards = student.cardPairsCount || 20;
      levelPoolsRef.current = {
        Easy: easyAll.filter((q) => !usedIds.has(q.id)).slice(0, maxCards),
        Medium: mediumAll.filter((q) => !usedIds.has(q.id)).slice(0, maxCards),
        HOTS: hotsAll.filter((q) => !usedIds.has(q.id)).slice(0, maxCards),
      };

      const firstAvailableIdx = LEVEL_ORDER.findIndex(
        (lvl) => levelPoolsRef.current[lvl].length > 0
      );
      if (firstAvailableIdx >= 0) {
        setupLevelArena(firstAvailableIdx);
      } else {
        setQuestions([]);
        setQuestionCards([]);
        setAnswerCards([]);
      }

      setLoadingArena(false);
    }

    loadCards();
  }, [student.subject, student.topic, student.semester, student.cardPairsCount, student.roomCode, setupLevelArena]);

  // Kalkulasi Skor Akhir 3 Level (40% + 30% + 20% + 10%)
  const finishGame = useCallback(
    async (correctCount: number, finalTimeSpent: number) => {
      if (isFinishedRef.current) return;
      isFinishedRef.current = true;
      setIsTimerRunning(false);

      const totalQ = 3; // 3 Level: Mudah, Sedang, HOTS
      const pairingRatio = Math.min(1, correctCount / totalQ);
      const pairingScore = Math.round(pairingRatio * 100);

      const recordedScores = argumentScoresRef.current;
      const argumentScore =
        recordedScores.length > 0
          ? Math.round(recordedScores.reduce((a, b) => a + b, 0) / recordedScores.length)
          : 0;

      const activityScore = Math.round((Math.min(totalQ, correctCount) / totalQ) * 100);

      const timeScore =
        timeLimitSeconds > 0
          ? Math.round(Math.max(0, (timeLimitSeconds - finalTimeSpent) / timeLimitSeconds) * 100)
          : 100;

      const finalScore = Math.round(
        pairingScore * 0.4 + argumentScore * 0.3 + activityScore * 0.2 + timeScore * 0.1
      );

      const levelBreakdown = LEVEL_ORDER.map((lvl) => levelResultsRef.current[lvl]);

      const breakdown: ScoreBreakdown = {
        scorePairing: pairingScore,
        scoreArgumentation: argumentScore,
        scoreActivity: activityScore,
        scoreTime: timeScore,
        finalScore,
        totalQuestions: totalQ,
        correctAnswers: correctCount,
        timeSpentSeconds: finalTimeSpent,
        timeLimitSeconds,
        levelBreakdown,
      };

      const updated = await updateGameSession(sessionRef.current.id, {
        correct_answers: correctCount,
        time_spent_seconds: finalTimeSpent,
        score_pairing: pairingScore,
        score_argumentation: argumentScore,
        score_activity: activityScore,
        score_time: timeScore,
        final_score: finalScore,
        status: "completed",
        completed_at: new Date().toISOString(),
      });

      onGameFinished(updated || sessionRef.current, breakdown);
    },
    [timeLimitSeconds, onGameFinished]
  );

  // Countdown Timer Interval
  useEffect(() => {
    if (!isTimerRunning || loadingArena) return;

    const interval = setInterval(() => {
      setTimeSpent((prev) => prev + 1);

      if (!isUnlimited) {
        setTimeLeft((prev) => {
          if (prev <= 1) return 0;
          if (prev <= 11) playTimerTick();
          return prev - 1;
        });
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [isTimerRunning, loadingArena, isUnlimited]);

  // Handle timeout saat timeLeft mencapai 0
  useEffect(() => {
    if (!isUnlimited && !loadingArena && timeLeft === 0 && !isFinishedRef.current) {
      alert("Waktu pengerjaan telah habis! Sistem akan menghitung skor akhirmu.");
      finishGame(correctAnswersRef.current, timeLimitSeconds);
    }
  }, [timeLeft, isUnlimited, loadingArena, timeLimitSeconds, finishGame]);

  // Buka Modal Argumentasi otomatis ketika Kartu Soal (huruf) dan Kartu Jawaban sudah sama-sama dipilih
  useEffect(() => {
    if (selectedQuestionCard && selectedAnswerCard) {
      setIsArgumentModalOpen(true);
    }
  }, [selectedQuestionCard, selectedAnswerCard]);

  // Handle Klik Kotak Kode Huruf Soal (Pemain 1) atau Kartu Jawaban (Pemain 2)
  const handleCardClick = (card: GameCard) => {
    if (card.isMatched || isArgumentModalOpen || currentFeedback) return;

    playCardClick();

    if (card.type === "question") {
      if (selectedQuestionCard?.id === card.id) {
        setSelectedQuestionCard(null);
      } else {
        setSelectedQuestionCard(card);
      }
    } else {
      if (selectedAnswerCard?.id === card.id) {
        setSelectedAnswerCard(null);
      } else {
        setSelectedAnswerCard(card);
      }
    }
  };

  // Handle Verifikasi Pasangan & Argumentasi
  const handleVerifyArgument = async (submission: ArgumentSubmission) => {
    if (!selectedQuestionCard || !selectedAnswerCard || !session) return;

    unlockAudio();
    setIsArgumentModalOpen(false);

    const isCorrect = selectedQuestionCard.questionId === selectedAnswerCard.questionId;
    const currentQ = questions.find((q) => q.id === selectedQuestionCard.questionId);

    // Upload Audio jika jenis argumentasi adalah Voice Note
    let finalAudioUrl = submission.audioUrl;
    if (submission.type === "voice" && submission.audioBlob) {
      const uploadRes = await uploadArgumentAudio(
        submission.audioBlob,
        `${student.studentName.replace(/\s+/g, "_")}`
      );
      if (uploadRes.url) {
        finalAudioUrl = uploadRes.url;
      }
    }

    // Evaluasi Kata Kunci Argumentasi
    const textToEvaluate =
      submission.type === "text" ? submission.text || "" : submission.transcript || "";

    let argumentValid: boolean | null = null;
    let matchedKeywords: string[] = [];
    if (currentQ && textToEvaluate.trim().length > 0) {
      const evalResult = evaluateArgument(textToEvaluate, currentQ);
      argumentValid = evalResult.valid;
      matchedKeywords = evalResult.matched;
    }

    let provisionalArgScore = 80;
    if (isCorrect) {
      if (argumentValid === true) {
        provisionalArgScore = submission.type === "voice" ? 90 : 85;
      } else if (argumentValid === false) {
        provisionalArgScore = 40;
      } else {
        provisionalArgScore = 80;
      }
    } else {
      provisionalArgScore = argumentValid === false ? 30 : 55;
    }
    argumentScoresRef.current.push(provisionalArgScore);

    // Simpan ke session_answers Supabase
    await saveSessionAnswer({
      session_id: session.id,
      question_id: selectedQuestionCard.questionId,
      user_answer_text: selectedAnswerCard.content,
      is_correct: isCorrect,
      argument_type: submission.type,
      argument_text: submission.text || null,
      argument_audio_url: finalAudioUrl || null,
      argument_score: provisionalArgScore,
    });

    const activeLevel = LEVEL_ORDER[currentLevelIndex];
    const currentLevelLabel = LEVEL_LABELS[activeLevel];
    let isGameOver = false;
    let nextLevelLabel: string | undefined = undefined;
    let nextAttemptsLeft = attemptsLeft;

    if (isCorrect) {
      const newMatchedCount = matchedPairsCount + 1;
      const newCorrectCount = correctAnswersRef.current + 1;

      setQuestionCards((prev) =>
        prev.map((c) => (c.id === selectedQuestionCard.id ? { ...c, isMatched: true } : c))
      );
      setAnswerCards((prev) =>
        prev.map((c) => (c.id === selectedAnswerCard.id ? { ...c, isMatched: true } : c))
      );
      setMatchedPairsCount(newMatchedCount);
      setCorrectAnswersCount(newCorrectCount);
      correctAnswersRef.current = newCorrectCount;

      levelResultsRef.current[activeLevel] = {
        level: activeLevel,
        label: currentLevelLabel,
        completed: true,
        attemptsUsed: MAX_ATTEMPTS_PER_LEVEL - attemptsLeft + 1,
        argumentScore: provisionalArgScore,
      };

      // Cari level berikutnya yang memiliki soal tersedia (Mudah -> Sedang -> HOTS)
      const nextIdx = LEVEL_ORDER.findIndex(
        (lvl, idx) => idx > currentLevelIndex && levelPoolsRef.current[lvl].length > 0
      );
      if (nextIdx === -1) {
        isGameOver = true;
        pendingNextLevelIndexRef.current = null;
      } else {
        isGameOver = false;
        pendingNextLevelIndexRef.current = nextIdx;
        nextLevelLabel = LEVEL_LABELS[LEVEL_ORDER[nextIdx]];
      }
    } else {
      nextAttemptsLeft = attemptsLeft - 1;
      setAttemptsLeft(nextAttemptsLeft);
      pendingNextLevelIndexRef.current = null;

      levelResultsRef.current[activeLevel] = {
        level: activeLevel,
        label: currentLevelLabel,
        completed: false,
        attemptsUsed: MAX_ATTEMPTS_PER_LEVEL - nextAttemptsLeft,
        argumentScore: provisionalArgScore,
      };

      if (nextAttemptsLeft <= 0) {
        isGameOver = true;
      }
    }

    // Jika salah, kunci dan pembahasan dirahasiakan
    setCurrentFeedback({
      isCorrect,
      questionText: selectedQuestionCard.content,
      chosenAnswerText: selectedAnswerCard.content,
      correctAnswerText: isCorrect ? currentQ?.answer_text || "" : "",
      explanation: isCorrect ? currentQ?.explanation || "Penjelasan materi penguatan." : "",
      argumentType: submission.type,
      argumentContent: submission.text || "Voice Note",
      audioUrl: finalAudioUrl,
      isGameOver,
      currentLevelLabel,
      nextLevelLabel,
      attemptsLeft: nextAttemptsLeft,
      argumentValid,
      matchedKeywords,
    });

    setSelectedQuestionCard(null);
    setSelectedAnswerCard(null);
  };

  const handleNextAfterFeedback = () => {
    const isOver = currentFeedback?.isGameOver;
    const nextLvlIdx = pendingNextLevelIndexRef.current;
    pendingNextLevelIndexRef.current = null;
    setCurrentFeedback(null);

    if (isOver) {
      finishGame(correctAnswersRef.current, timeSpentRef.current);
    } else if (nextLvlIdx !== null) {
      setupLevelArena(nextLvlIdx);
    }
  };

  if (loadingArena) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center p-8">
        <Sparkles className="w-10 h-10 text-emerald-500 animate-spin mb-4" />
        <h3 className="text-base font-black text-slate-950 dark:text-slate-50">
          Menyiapkan Arena Kartu Make A Match...
        </h3>
        <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 mt-1">
          Menyiapkan kotak kode huruf soal dan kartu jawaban tanpa pengecoh
        </p>
      </div>
    );
  }

  if (questions.length === 0) {
    return (
      <div className="min-h-[50vh] flex flex-col items-center justify-center p-8 text-center">
        <h3 className="text-lg font-black text-slate-900 dark:text-slate-100 mb-2">
          Tidak ada soal yang tersedia
        </h3>
        <p className="text-sm font-semibold text-slate-600 dark:text-slate-400 mb-4">
          Silakan kembali ke menu pendaftaran untuk memilih materi atau tingkat lain.
        </p>
        <button
          type="button"
          onClick={onExitGame}
          className="px-6 py-2.5 rounded-2xl bg-emerald-600 text-white font-black text-sm cursor-pointer"
        >
          Kembali ke Pendaftaran
        </button>
      </div>
    );
  }

  const isTimeCritical = timeLeft <= 30;
  const activeLevel = LEVEL_ORDER[currentLevelIndex];
  const selectedQuestionIndex = selectedQuestionCard
    ? questionCards.findIndex((c) => c.id === selectedQuestionCard.id)
    : -1;
  const selectedLetterCode =
    selectedQuestionIndex >= 0 ? getLetterCode(selectedQuestionIndex) : null;
  const progressPercent = Math.round((correctAnswersCount / 3) * 100);

  return (
    <div className="max-w-7xl mx-auto px-4 py-4 sm:py-6 animate-fade-in">
      {/* Top Game Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 p-4 sm:p-5 rounded-3xl bg-white dark:bg-slate-900 border-2 border-slate-200 dark:border-slate-800 shadow-sm mb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-black text-slate-950 dark:text-slate-50 text-base sm:text-lg flex items-center gap-1.5">
              {student.playerMode === "group" || student.playerMode === "pair" ? (
                <Users className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <User className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
              )}
              <span>{student.studentName}</span>
            </span>
            <span className="text-[10px] font-black px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-950 dark:bg-emerald-900/60 dark:text-emerald-200 border border-emerald-300 dark:border-emerald-700">
              {student.studentClass}
            </span>
            <span className="text-[10px] font-black px-2.5 py-0.5 rounded-full bg-blue-100 text-blue-950 dark:bg-blue-900/60 dark:text-blue-200 border border-blue-300 dark:border-blue-700">
              {LEVEL_LABELS[activeLevel]}
            </span>
            {student.subject && (
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                {student.subject === "ALL" ? "Semua Mapel" : student.subject}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 mt-1">
            <span className="text-xs font-bold text-slate-600 dark:text-slate-400">
              Kode Sesi: {student.roomCode}
            </span>
            {student.groupMembers && (
              <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate max-w-xs">
                • Anggota: {student.groupMembers}
              </span>
            )}
          </div>
        </div>

        {/* Kesempatan, Progress Level & Countdown Timer */}
        <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3 sm:gap-4">
          {/* Sisa Kesempatan */}
          <div
            className={`px-3.5 py-1.5 rounded-2xl border-2 text-center ${
              attemptsLeft === 1
                ? "bg-rose-50 dark:bg-rose-950/60 border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200 animate-pulse"
                : attemptsLeft === 2
                ? "bg-amber-50 dark:bg-amber-950/60 border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-200"
                : "bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200"
            }`}
          >
            <span className="text-[10px] uppercase font-black block leading-tight">
              Kesempatan Level Ini
            </span>
            <span className="text-xs sm:text-sm font-black">
              {"❤️".repeat(Math.max(0, attemptsLeft))}{"🤍".repeat(Math.max(0, MAX_ATTEMPTS_PER_LEVEL - attemptsLeft))} ({attemptsLeft}/{MAX_ATTEMPTS_PER_LEVEL})
            </span>
          </div>

          <div className="text-left sm:text-right">
            <span className="text-[11px] text-slate-700 dark:text-slate-300 uppercase font-black block">
              Progres Level
            </span>
            <span className="text-xs sm:text-sm font-black text-slate-950 dark:text-slate-50">
              {correctAnswersCount} / 3 Level Selesai
            </span>
          </div>

          {/* Timer Display */}
          <div
            className={`flex items-center gap-2 px-4 py-2 rounded-2xl border-2 transition-all ${
              isUnlimited
                ? "bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-950 dark:text-slate-50 font-black"
                : isTimeCritical
                ? "bg-rose-100 dark:bg-rose-950/80 border-rose-400 text-rose-950 dark:text-rose-200 animate-pulse font-black"
                : "bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-950 dark:text-slate-50 font-black"
            }`}
          >
            <Clock className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <span className="font-mono font-black text-base sm:text-lg tabular-nums">
              {isUnlimited ? `♾️ ${formatTime(timeSpent)}` : formatTime(timeLeft)}
            </span>
          </div>

          <button
            type="button"
            onClick={onExitGame}
            className="p-2 rounded-xl text-slate-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors border border-slate-200 dark:border-slate-700 cursor-pointer"
            title="Keluar Permainan"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Stepper 3 Level (Mudah -> Sedang -> HOTS) */}
      <div className="grid grid-cols-3 gap-2 mb-3">
        {LEVEL_ORDER.map((lvl, idx) => {
          const isDone = levelResultsRef.current[lvl]?.completed;
          const isCurrent = idx === currentLevelIndex;
          const hasQuestions = (levelPoolsRef.current[lvl] || []).length > 0;
          return (
            <div
              key={lvl}
              className={`px-3 py-2 rounded-2xl border-2 text-center text-xs font-black transition-all ${
                isDone
                  ? "bg-emerald-50 dark:bg-emerald-950/50 border-emerald-400 text-emerald-800 dark:text-emerald-200"
                  : isCurrent
                  ? "bg-blue-600 border-blue-700 text-white shadow-md shadow-blue-600/20"
                  : !hasQuestions
                  ? "bg-slate-100 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-400 opacity-60"
                  : "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400"
              }`}
            >
              {isDone ? "✓ " : isCurrent ? "▶ " : ""}
              {LEVEL_LABELS[lvl]}
            </div>
          );
        })}
      </div>

      {/* Progress Bar */}
      <div className="w-full bg-slate-200 dark:bg-slate-800 h-2.5 rounded-full overflow-hidden mb-5 shadow-inner">
        <div
          className="bg-gradient-to-r from-emerald-500 via-teal-500 to-emerald-600 h-full transition-all duration-500 ease-out rounded-full"
          style={{ width: `${progressPercent}%` }}
        />
      </div>

      {/* Arena Grid: 2 Kolom (Kiri: Kotak Kode Huruf Kartu Soal • Kanan: Semua Kartu Jawaban Tanpa Kode) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8 items-start">
        {/* KOLOM 1 (5 Kolom): KARTU SOAL — KOTAK KODE HURUF (A-T...) */}
        <div className="lg:col-span-5 space-y-4">
          <div className="flex items-center justify-between px-1">
            <h3 className="text-xs font-black uppercase tracking-wider text-blue-900 dark:text-blue-300 flex items-center gap-2">
              <span className="w-3 h-3 rounded-full bg-blue-600 shadow-sm" />
              <span>1. Kartu Soal (Pilih Kode Huruf)</span>
            </h3>
            <span className="text-xs font-black text-blue-950 dark:text-blue-200 bg-blue-100 dark:bg-blue-950/70 px-2.5 py-0.5 rounded-full border border-blue-200 dark:border-blue-800">
              {questionCards.filter((c) => !c.isMatched).length} Tersisa
            </span>
          </div>

          {/* Kotak-Kotak Kode Huruf (A, B, C, ... sesuai jumlah soal) */}
          <div className="grid grid-cols-4 sm:grid-cols-5 gap-2.5 p-4 rounded-3xl bg-white dark:bg-slate-900 border-2 border-slate-200 dark:border-slate-800 shadow-sm">
            {questionCards.map((card, idx) => {
              const letter = getLetterCode(idx);
              const isSelected = selectedQuestionCard?.id === card.id;

              return (
                <motion.button
                  key={card.id}
                  type="button"
                  disabled={card.isMatched}
                  whileHover={!card.isMatched ? { scale: 1.05 } : {}}
                  whileTap={!card.isMatched ? { scale: 0.95 } : {}}
                  onClick={() => handleCardClick(card)}
                  className={`relative h-14 sm:h-16 rounded-2xl border-2 font-black text-lg sm:text-xl flex flex-col items-center justify-center transition-all select-none ${
                    card.isMatched
                      ? "bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400 opacity-55 cursor-default"
                      : isSelected
                      ? "bg-blue-600 text-white border-blue-700 shadow-lg shadow-blue-600/30 ring-2 ring-blue-400 cursor-pointer"
                      : "bg-blue-50 dark:bg-slate-800 text-blue-950 dark:text-blue-200 border-blue-200 dark:border-blue-900 hover:border-blue-500 hover:bg-blue-100 dark:hover:bg-slate-700 cursor-pointer"
                  }`}
                  title={
                    card.isMatched
                      ? `Soal ${letter} sudah tercocokkan`
                      : `Klik untuk membuka pertanyaan ${letter}`
                  }
                >
                  <span>{letter}</span>
                  {card.isMatched && (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 absolute top-1.5 right-1.5" />
                  )}
                </motion.button>
              );
            })}
          </div>

          {/* Panel Pertanyaan yang Terbuka Setelah Klik Huruf */}
          {selectedQuestionCard ? (
            <div className="p-6 rounded-3xl border-2 border-blue-400 dark:border-blue-700 bg-gradient-to-b from-blue-50 to-blue-100/70 dark:from-slate-900 dark:to-blue-950/50 shadow-md animate-fade-in">
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-black uppercase tracking-wider px-3 py-1 rounded-full bg-blue-600 text-white shadow-sm">
                  Pertanyaan Kotak {selectedLetterCode}
                </span>
                <span className="text-[11px] font-bold text-blue-900 dark:text-blue-300">
                  Kartu Soal Terbuka
                </span>
              </div>

              {selectedQuestionCard.imageUrl && (
                <div className="relative w-full h-40 mb-3 rounded-2xl overflow-hidden border border-blue-200 dark:border-blue-800 bg-white/80 dark:bg-slate-800">
                  <Image
                    src={selectedQuestionCard.imageUrl}
                    alt={`Ilustrasi Soal ${selectedLetterCode}`}
                    fill
                    className="object-contain p-2"
                    unoptimized
                  />
                </div>
              )}

              <p className="text-base sm:text-lg font-black text-slate-950 dark:text-slate-50 leading-relaxed">
                {selectedQuestionCard.content}
              </p>

              <p className="mt-4 pt-3 border-t border-blue-200 dark:border-blue-800/60 text-xs font-bold text-blue-900 dark:text-blue-300">
                Sekarang pasangan/pemain 2 dapat mencari dan mengetuk Kartu Jawaban yang tepat di sebelah kanan!
              </p>
            </div>
          ) : (
            <div className="p-6 rounded-3xl border-2 border-dashed border-blue-300 dark:border-blue-800 bg-blue-50/40 dark:bg-slate-900/60 text-center">
              <HelpCircle className="w-8 h-8 text-blue-500 mx-auto mb-2" />
              <p className="text-sm font-black text-slate-900 dark:text-slate-100">
                Klik Salah Satu Kode Huruf ({getLetterCode(0)}–{getLetterCode(questionCards.length - 1)})
              </p>
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-400 mt-1">
                Pertanyaan akan muncul di sini setelah kotak huruf dipilih oleh pemain pertama.
              </p>
            </div>
          )}
        </div>

        {/* KOLOM 2 (7 Kolom): KARTU JAWABAN (SEMUA JAWABAN TANPA KODE) */}
        <div className="lg:col-span-7 space-y-3">
          <div className="flex items-center justify-between px-1">
            <h3 className="text-xs font-black uppercase tracking-wider text-emerald-900 dark:text-emerald-300 flex items-center gap-2">
              <span className="w-3 h-3 rounded-full bg-emerald-600 shadow-sm" />
              <span>2. Kartu Jawaban (Pilih Pasangan yang Tepat)</span>
            </h3>
            <span className="text-xs font-black text-emerald-900 dark:text-emerald-300 bg-emerald-100 dark:bg-emerald-950/70 px-2.5 py-0.5 rounded-full border border-emerald-200 dark:border-emerald-800">
              {answerCards.filter((c) => !c.isMatched).length} Tersisa
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {answerCards.map((card) => {
              const isSelected = selectedAnswerCard?.id === card.id;

              return (
                <motion.div
                  key={card.id}
                  whileHover={!card.isMatched ? { scale: 1.02 } : {}}
                  whileTap={!card.isMatched ? { scale: 0.98 } : {}}
                  onClick={() => handleCardClick(card)}
                  className={`relative p-4 sm:p-5 rounded-3xl border-2 transition-all min-h-[115px] flex flex-col justify-between select-none ${
                    card.isMatched
                      ? "bg-slate-100 dark:bg-slate-800/40 border-slate-300 dark:border-slate-800 opacity-40 cursor-default"
                      : isSelected
                      ? "bg-emerald-600 text-white border-emerald-700 shadow-xl shadow-emerald-600/30 scale-[1.02] cursor-pointer"
                      : "bg-emerald-50/90 dark:bg-slate-900 border-emerald-200 dark:border-emerald-900 hover:border-emerald-400 dark:hover:border-emerald-700 shadow-sm cursor-pointer"
                  }`}
                >
                  <div className="flex items-center justify-between mb-1.5">
                    <span
                      className={`text-[10px] font-black uppercase tracking-wide px-2.5 py-0.5 rounded-full ${
                        isSelected
                          ? "bg-emerald-500 text-white"
                          : "bg-emerald-200/80 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-200 border border-emerald-300 dark:border-emerald-800"
                      }`}
                    >
                      Kartu Jawaban
                    </span>
                    {card.isMatched && <CheckCircle2 className="w-4 h-4 text-emerald-500" />}
                  </div>

                  {card.imageUrl && (
                    <div className="relative w-full h-24 mb-2 rounded-xl overflow-hidden border border-emerald-200 dark:border-emerald-800 bg-white/50">
                      <Image
                        src={card.imageUrl}
                        alt="Ilustrasi Jawaban"
                        fill
                        className="object-contain p-1"
                        unoptimized
                      />
                    </div>
                  )}

                  <p
                    className={`text-xs sm:text-sm font-black leading-snug ${
                      isSelected ? "text-white" : "text-slate-950 dark:text-slate-50"
                    }`}
                  >
                    {card.content}
                  </p>

                  <div className="mt-2 text-right">
                    <span
                      className={`text-[10px] font-extrabold ${
                        isSelected
                          ? "text-emerald-100"
                          : card.isMatched
                          ? "text-slate-400"
                          : "text-emerald-800 dark:text-emerald-300"
                      }`}
                    >
                      {card.isMatched
                        ? "Tercocokkan"
                        : isSelected
                        ? "Terpilih"
                        : "Ketuk untuk memilih"}
                    </span>
                  </div>
                </motion.div>
              );
            })}
          </div>
        </div>
      </div>

      {/* MODAL ARGUMENTASI INTERAKTIF */}
      {isArgumentModalOpen && selectedQuestionCard && selectedAnswerCard && (
        <ArgumentModal
          isOpen={isArgumentModalOpen}
          questionCard={selectedQuestionCard}
          answerCard={selectedAnswerCard}
          onVerify={handleVerifyArgument}
          onCancel={() => {
            setIsArgumentModalOpen(false);
            setSelectedAnswerCard(null);
          }}
        />
      )}

      {/* MODAL FEEDBACK MULTIMEDIA */}
      {currentFeedback && (
        <FeedbackModal
          feedback={currentFeedback}
          onNext={handleNextAfterFeedback}
        />
      )}
    </div>
  );
}
