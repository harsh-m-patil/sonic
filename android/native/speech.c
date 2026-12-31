// Speech.java's side of TinyASR. Every call for a model comes from one thread, so nothing here locks.
// Text goes back as UTF-8 bytes: NewStringUTF takes Java's own encoding and breaks on other text.
#define _GNU_SOURCE
#include <jni.h>
#include <sched.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "tinyasr.h"

#define CALL(type, name) JNIEXPORT type JNICALL Java_dev_pipocket_app_Speech_##name
#define MOST_SAMPLES 16000

static jlong refuse(JNIEnv *env, const char *reason) {
    jclass error = (*env)->FindClass(env, "java/lang/IllegalStateException");
    if (error != NULL) (*env)->ThrowNew(env, error, reason);
    return 0;
}

static jbyteArray bytes(JNIEnv *env, const char *text) {
    if (text == NULL) text = "[]";
    jsize length = (jsize)strlen(text);
    jbyteArray copy = (*env)->NewByteArray(env, length);
    if (copy != NULL) (*env)->SetByteArrayRegion(env, copy, 0, length, (const jbyte *)text);
    return copy;
}

// Steps wait for their slowest part, so a small core would slow the big ones down.
static int use_big_cores(void) {
    int capacity[CPU_SETSIZE], count = 0, most = 0, big = 0;
    for (; count < CPU_SETSIZE; count++) {
        char path[64];
        snprintf(path, sizeof path, "/sys/devices/system/cpu/cpu%d/cpu_capacity", count);
        FILE *file = fopen(path, "r");
        if (file == NULL) break;
        if (fscanf(file, "%d", &capacity[count]) != 1) capacity[count] = 0;
        fclose(file);
        if (capacity[count] > most) most = capacity[count];
    }
    cpu_set_t cores;
    CPU_ZERO(&cores);
    for (int i = 0; i < count; i++) {
        if (most > 0 && capacity[i] * 10 >= most * 9) {
            CPU_SET(i, &cores);
            big++;
        }
    }
    if (big > 0 && sched_setaffinity(0, sizeof cores, &cores) != 0) return 1;
    return big < 1 ? 1 : big > 4 ? 4 : big;
}

CALL(jlong, load)(JNIEnv *env, jclass type, jstring model, jstring vad) {
    char reason[256] = "";
    const char *model_path = (*env)->GetStringUTFChars(env, model, NULL);
    if (model_path == NULL) return 0;
    const char *vad_path = (*env)->GetStringUTFChars(env, vad, NULL);
    if (vad_path == NULL) {
        (*env)->ReleaseStringUTFChars(env, model, model_path);
        return 0;
    }
    tinyasr_models *models = tinyasr_load_file(model_path, vad_path, reason, sizeof reason);
    (*env)->ReleaseStringUTFChars(env, vad, vad_path);
    (*env)->ReleaseStringUTFChars(env, model, model_path);
    if (models == NULL) return refuse(env, reason);
    tinyasr_set_threads(models, (uint32_t)use_big_cores());
    return (jlong)(intptr_t)models;
}

CALL(void, unload)(JNIEnv *env, jclass type, jlong models) {
    tinyasr_free((tinyasr_models *)(intptr_t)models);
}

CALL(jlong, open)(JNIEnv *env, jclass type, jlong models, jstring language) {
    char reason[256] = "";
    const char *code = (*env)->GetStringUTFChars(env, language, NULL);
    if (code == NULL) return 0;
    tinyasr_session *session = tinyasr_session_new((const tinyasr_models *)(intptr_t)models, code, NULL, 0, 0, reason, sizeof reason);
    (*env)->ReleaseStringUTFChars(env, language, code);
    if (session == NULL) return refuse(env, reason);
    return (jlong)(intptr_t)session;
}

CALL(jbyteArray, push)(JNIEnv *env, jclass type, jlong session, jshortArray audio, jint count) {
    jshort samples[MOST_SAMPLES];
    float pcm[MOST_SAMPLES];
    if (count < 0 || count > MOST_SAMPLES) {
        refuse(env, "Too much audio at once");
        return NULL;
    }
    (*env)->GetShortArrayRegion(env, audio, 0, count, samples);
    if ((*env)->ExceptionCheck(env)) return NULL;
    for (jint i = 0; i < count; i++) pcm[i] = samples[i] / 32768.0f;
    return bytes(env, tinyasr_session_push((tinyasr_session *)(intptr_t)session, pcm, (size_t)count));
}

CALL(jbyteArray, finish)(JNIEnv *env, jclass type, jlong session) {
    return bytes(env, tinyasr_session_finish((tinyasr_session *)(intptr_t)session));
}

CALL(void, close)(JNIEnv *env, jclass type, jlong session) {
    tinyasr_session_free((tinyasr_session *)(intptr_t)session);
}
