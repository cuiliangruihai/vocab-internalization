document.querySelectorAll(".quiz[data-answer]").forEach((quiz) => {
  const feedback = quiz.querySelector("[data-feedback]");
  const buttons = [...quiz.querySelectorAll("[data-choice]")];

  buttons.forEach((button) => {
    button.addEventListener("click", () => {
      const correct = button.dataset.choice === quiz.dataset.answer;
      buttons.forEach((option) => {
        option.setAttribute("aria-pressed", String(option === button));
        option.classList.remove("correct", "incorrect");
      });
      button.classList.add(correct ? "correct" : "incorrect");
      feedback.textContent = correct
        ? quiz.dataset.correctFeedback
        : quiz.dataset.incorrectFeedback;
      feedback.className = `feedback ${correct ? "is-correct" : "is-incorrect"}`;
    });
  });
});
