package io.github.cuiliangruihai.learnenglish;

import static org.junit.Assert.*;

import android.content.Context;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Device smoke check: run on a QA device with a local English voice installed. */
@RunWith(AndroidJUnit4.class)
public class DeviceSpeechInstrumentedTest {
    @Test
    public void localEnglishVoiceCompletesAndStopsSpeech() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertEquals("io.github.cuiliangruihai.learnenglish", context.getPackageName());
        CountDownLatch initialized = new CountDownLatch(1);
        AtomicInteger initialization = new AtomicInteger(-1);
        TextToSpeech speech = new TextToSpeech(context, status -> {
            initialization.set(status);
            initialized.countDown();
        });
        try {
            assertTrue("Speech engine did not initialize", initialized.await(15, TimeUnit.SECONDS));
            assertEquals("Speech engine unavailable", TextToSpeech.SUCCESS, initialization.get());
            Voice chosen = null;
            int englishCount = 0;
            Set<Voice> voices = speech.getVoices();
            if (voices != null) for (Voice voice : voices) {
                if (!voice.isNetworkConnectionRequired() && voice.getLocale().getLanguage().equals("en")) {
                    englishCount++;
                    if (chosen == null || voice.getLocale().toLanguageTag().equals("en-US")) chosen = voice;
                }
            }
            Bundle report = new Bundle();
            report.putInt("local_english_voices", englishCount);
            report.putString("voice", chosen == null ? "unavailable" : chosen.getName());
            InstrumentationRegistry.getInstrumentation().sendStatus(0, report);
            assertNotNull("No offline English voice is installed on this QA device", chosen);
            assertEquals(TextToSpeech.SUCCESS, speech.setVoice(chosen));
            CountDownLatch completed = new CountDownLatch(1);
            CountDownLatch started = new CountDownLatch(1);
            CountDownLatch stopped = new CountDownLatch(1);
            AtomicInteger errors = new AtomicInteger();
            speech.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onStart(String id) { if (id.equals("qa-stop")) started.countDown(); }
                @Override public void onDone(String id) { if (id.equals("qa-word")) completed.countDown(); }
                @Override public void onError(String id) { errors.incrementAndGet(); }
                @Override public void onStop(String id, boolean interrupted) { if (id.equals("qa-stop")) stopped.countDown(); }
            });
            assertEquals(TextToSpeech.SUCCESS, speech.speak("orchard", TextToSpeech.QUEUE_FLUSH, null, "qa-word"));
            assertTrue("English word did not finish", completed.await(15, TimeUnit.SECONDS));
            String phrase = "An orchard behind the old house. ";
            StringBuilder longSpeech = new StringBuilder();
            for (int index = 0; index < 30; index++) longSpeech.append(phrase);
            assertEquals(TextToSpeech.SUCCESS, speech.speak(longSpeech.toString(), TextToSpeech.QUEUE_FLUSH, null, "qa-stop"));
            assertTrue("Long speech did not start", started.await(10, TimeUnit.SECONDS));
            assertEquals(TextToSpeech.SUCCESS, speech.stop());
            assertTrue("Active speech did not stop", stopped.await(5, TimeUnit.SECONDS));
            assertEquals("Speech engine reported playback errors", 0, errors.get());
        } finally {
            speech.stop();
            speech.shutdown();
        }
    }
}
