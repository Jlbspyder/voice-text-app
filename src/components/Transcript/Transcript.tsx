type TranscriptProps = {
  question: string;
  headingId?: string;
};

export function Transcript({
  question,
  headingId = "question-heading",
}: TranscriptProps) {
  return (
    <section
      className="chat-question"
      aria-labelledby={headingId}
    >
      <h2
        id={headingId}
        className="sr-only"
      >
        Your message
      </h2>
      <p className="whitespace-pre-wrap text-base leading-7 text-[#222222]">
        {question}
      </p>
    </section>
  );
}
