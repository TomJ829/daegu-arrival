// supabase/functions/_shared/types.ts에서 만든 파일. 직접 고치지 않는다.



/** 사용자에게 그대로 보여줄 수 있는 오류. 인증키나 URL을 넣지 않는다. */
export class UserError extends Error {
  status        ;
  constructor(message        , status = 400) {
    super(message);
    this.status = status;
  }
}


                            
                                                                                  

                                
                               
                                        
                                                 

/** pending은 7, 5, 3, 1분 중 남은 알림과 0(도착하면 탔는지 묻기). 물어본 뒤에는 -1 하나만 남는다. 여정은 바뀔 때마다 1씩 느는 번호 하나를 넣어 겹친 실행을 가려낸다. */






/** 지도에 그릴 구간 하나. 화면의 directions.js가 만든다. */


/** 사용자가 눌러서 고르는 화면 */


// deno-lint-ignore no-explicit-any


/** 저장소. 실제로는 Supabase, 테스트에서는 메모리를 쓴다. */





                                    









                            

             


                                 



                                





                                                





